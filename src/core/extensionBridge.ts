import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

export type ExtensionCommand =
  | 'RUN_FLOW_T2V'
  | 'RUN_FLOW_T2I'
  | 'CHECK_HEALTH'
  | 'INSPECT_PAGE'
  | 'NAVIGATE'
  | 'FETCH_AND_UPLOAD_VIDEO'
  | 'FETCH_AND_UPLOAD_IMAGE'
  | 'CANCEL_JOB';

export interface ExtensionSessionInfo {
  accountId: string;
  connectedAt: string;
  lastPingAt: string;
  version?: string;
  tabUrl?: string;
  tabCount?: number;
  email?: string;
  credits?: number;
}

interface InternalSession {
  accountId: string;
  token: string;
  ws: WebSocket;
  connectedAt: string;
  lastPingAt: number;
  version?: string;
  tabUrl?: string;
  tabCount?: number;
  email?: string;
  credits?: number;
}

interface PendingRpc {
  accountId: string;
  command: ExtensionCommand;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class ExtensionRpcError extends Error {
  readonly code: string;

  constructor(message: string, code = 'UNKNOWN') {
    super(message);
    this.name = 'ExtensionRpcError';
    this.code = code;
  }
}

export class ExtensionBridge extends EventEmitter {
  private wss: WebSocketServer;
  private tokens = new Map<string, string>();
  private sessions = new Map<string, InternalSession>();
  private pendingRpcs = new Map<string, PendingRpc>();
  private connectionWaiters = new Map<string, Array<{ resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>>();

  constructor() {
    super();
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));
  }

  attachToServer(httpServer: HttpServer): void {
    httpServer.on('upgrade', (req, socket, head) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.pathname !== '/ws/extension') return;

        const accountId = url.searchParams.get('accountId') || '';
        const token = url.searchParams.get('token') || '';
        if (!this.validateToken(accountId, token)) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }

        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.wss.emit('connection', ws, req);
        });
      } catch {
        socket.destroy();
      }
    });
  }

  issueToken(accountId: string): string {
    const token = crypto.randomBytes(16).toString('hex');
    this.tokens.set(accountId, token);
    return token;
  }

  validateToken(accountId: string, token: string): boolean {
    if (!accountId || !token) return false;
    const expected = this.tokens.get(accountId);
    return Boolean(expected && expected === token);
  }

  isConnected(accountId: string): boolean {
    const session = this.sessions.get(accountId);
    return Boolean(session && session.ws.readyState === WebSocket.OPEN);
  }

  getConnectedCount(): number {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.ws.readyState === WebSocket.OPEN) count++;
    }
    return count;
  }

  getSessionInfo(accountId: string): ExtensionSessionInfo | null {
    const s = this.sessions.get(accountId);
    if (!s || s.ws.readyState !== WebSocket.OPEN) return null;
    return {
      accountId: s.accountId,
      connectedAt: s.connectedAt,
      lastPingAt: new Date(s.lastPingAt).toISOString(),
      version: s.version,
      tabUrl: s.tabUrl,
      tabCount: s.tabCount,
      email: s.email,
      credits: s.credits
    };
  }

  async waitForConnection(accountId: string, timeoutMs = 25000): Promise<void> {
    if (this.isConnected(accountId)) return;

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const list = this.connectionWaiters.get(accountId) || [];
        this.connectionWaiters.set(
          accountId,
          list.filter((w) => w.timer !== timer)
        );
        reject(new Error(`Timeout ${Math.round(timeoutMs / 1000)}s chờ Chrome Extension kết nối tới Hub.`));
      }, timeoutMs);

      const list = this.connectionWaiters.get(accountId) || [];
      list.push({ resolve, reject, timer });
      this.connectionWaiters.set(accountId, list);
    });
  }

  async sendCommand<T = unknown>(
    accountId: string,
    command: ExtensionCommand,
    payload: Record<string, unknown> = {},
    timeoutMs = 240000
  ): Promise<T> {
    const session = this.sessions.get(accountId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      throw new ExtensionRpcError(
        `Chrome Extension của tài khoản ${accountId} chưa kết nối.`,
        'EXTENSION_DISCONNECTED'
      );
    }

    const requestId = `rpc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        reject(
          new ExtensionRpcError(
            `Timeout ${Math.round(timeoutMs / 1000)}s chờ Extension thực thi lệnh ${command}.`,
            'TIMEOUT'
          )
        );
      }, timeoutMs);

      this.pendingRpcs.set(requestId, {
        accountId,
        command,
        resolve: (val) => resolve(val as T),
        reject,
        timer
      });

      try {
        session.ws.send(
          JSON.stringify({
            type: 'RPC_REQUEST',
            requestId,
            command,
            payload
          })
        );
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpcs.delete(requestId);
        reject(
          new ExtensionRpcError(
            `Không gửi được lệnh ${command} tới Extension: ${err instanceof Error ? err.message : String(err)}`,
            'EXTENSION_DISCONNECTED'
          )
        );
      }
    });
  }

  disconnectAccount(accountId: string): void {
    const session = this.sessions.get(accountId);
    if (session) {
      this.sessions.delete(accountId);
      try {
        session.ws.close();
      } catch {
        // Ignore
      }
    }
    this.rejectPendingForAccount(accountId, 'Worker đã đóng kết nối.');
    this.emit('connection_changed', { accountId, connected: false });
  }

  closeAll(): void {
    for (const accountId of Array.from(this.sessions.keys())) {
      this.disconnectAccount(accountId);
    }
    this.wss.close();
  }

  private rejectPendingForAccount(accountId: string, reason: string): void {
    for (const [reqId, pending] of this.pendingRpcs.entries()) {
      if (pending.accountId === accountId) {
        clearTimeout(pending.timer);
        this.pendingRpcs.delete(reqId);
        pending.reject(new ExtensionRpcError(reason, 'EXTENSION_DISCONNECTED'));
      }
    }
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const accountId = url.searchParams.get('accountId') || '';
    const token = url.searchParams.get('token') || '';

    const prev = this.sessions.get(accountId);
    if (prev && prev.ws !== ws) {
      try {
        prev.ws.close();
      } catch {
        // Ignore
      }
    }

    const session: InternalSession = {
      accountId,
      token,
      ws,
      connectedAt: new Date().toISOString(),
      lastPingAt: Date.now()
    };
    this.sessions.set(accountId, session);

    ws.send(JSON.stringify({ type: 'WELCOME', serverTime: Date.now(), accountId }));

    const waiters = this.connectionWaiters.get(accountId);
    if (waiters && waiters.length > 0) {
      this.connectionWaiters.delete(accountId);
      for (const w of waiters) {
        clearTimeout(w.timer);
        w.resolve();
      }
    }
    this.emit('connection_changed', { accountId, connected: true });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf-8')) as Record<string, unknown>;
        this.handleMessage(session, msg);
      } catch {
        // Ignore malformed JSON
      }
    });

    ws.on('close', () => {
      if (this.sessions.get(accountId)?.ws === ws) {
        this.sessions.delete(accountId);
        this.rejectPendingForAccount(accountId, 'Extension WebSocket bị ngắt kết nối.');
        this.emit('connection_changed', { accountId, connected: false });
      }
    });

    ws.on('error', () => {
      // Handled by close event
    });
  }

  private handleMessage(session: InternalSession, msg: Record<string, unknown>): void {
    const type = String(msg.type || '');
    session.lastPingAt = Date.now();

    if (type === 'HELLO') {
      if (typeof msg.version === 'string') session.version = msg.version;
      if (typeof msg.url === 'string') session.tabUrl = msg.url;
      if (typeof msg.tabCount === 'number') session.tabCount = msg.tabCount;
      if (typeof msg.email === 'string' && msg.email.includes('@')) session.email = msg.email;
      if (typeof msg.credits === 'number') session.credits = msg.credits;
      this.emit('account_meta', {
        accountId: session.accountId,
        email: session.email,
        credits: session.credits,
        tabUrl: session.tabUrl
      });
      return;
    }

    if (type === 'HEARTBEAT') {
      if (typeof msg.url === 'string') session.tabUrl = msg.url;
      if (typeof msg.tabCount === 'number') session.tabCount = msg.tabCount;
      if (typeof msg.email === 'string' && msg.email.includes('@')) session.email = msg.email;
      if (typeof msg.credits === 'number') session.credits = msg.credits;
      session.ws.send(JSON.stringify({ type: 'PONG', serverTime: Date.now() }));
      return;
    }

    if (type === 'EVENT') {
      const eventName = String(msg.event || '');
      const payload = (msg.payload || {}) as Record<string, unknown>;
      if (eventName === 'EMAIL_DETECTED' && typeof payload.email === 'string') {
        session.email = payload.email;
        this.emit('account_meta', { accountId: session.accountId, email: payload.email });
      } else if (eventName === 'CREDITS_DETECTED' && typeof payload.credits === 'number') {
        session.credits = payload.credits;
        this.emit('account_meta', { accountId: session.accountId, credits: payload.credits });
      } else if (eventName === 'PROGRESS') {
        this.emit('progress', {
          accountId: session.accountId,
          jobId: msg.jobId ? String(msg.jobId) : undefined,
          ...payload
        });
      }
      return;
    }

    if (type === 'RPC_RESULT') {
      const requestId = String(msg.requestId || '');
      const pending = this.pendingRpcs.get(requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingRpcs.delete(requestId);

      if (msg.ok) {
        pending.resolve(msg.data);
      } else {
        const errMsg = typeof msg.error === 'string' ? msg.error : 'Extension RPC failed';
        const errCode = typeof msg.errorCode === 'string' ? msg.errorCode : 'UNKNOWN';
        pending.reject(new ExtensionRpcError(errMsg, errCode));
      }
    }
  }
}
