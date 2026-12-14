import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AccountStore, type GoogleAccount } from './accountStore.js';
import { BrowserDriver } from './browserDriver.js';
import {
  JOBS_FILE,
  SERVER_BASE_URL,
  WORKER_IDLE_TTL_MS,
  ensureAppDirs,
  loadSettings,
  normalizeAspectRatio,
  normalizeDurationSeconds,
  normalizeOutputsCount,
  normalizeResolution,
  normalizeSubMode,
  normalizeVeoModel,
  type AspectRatio,
  type FlowSubMode,
  type OutputsCount,
  type ProviderId,
  type VeoModelId,
  type VideoResolution
} from './config.js';
import { ExtensionBridge } from './extensionBridge.js';
import { LibraryStore, type VideoLibraryItem } from './libraryStore.js';
import {
  ProjectStore,
  buildSceneFilePath,
  getProjectAssetsDir,
  getProjectOutputDir,
  slugifySafe,
  type VisualPromptMode
} from './projectStore.js';
import { extractLastFramePng } from './frameUtils.js';
import { compileScenePrompt } from './promptOptimizer.js';
import { GoogleFlowProvider } from './providers/googleFlowProvider.js';
import {
  VeoProviderError,
  type FlowReferenceMedia,
  type VeoProvider
} from './providers/types.js';
import {
  downloadVideoToFile,
  readMp4Metadata,
  sanitizeVideoPrompt
} from './videoUtils.js';

export interface VeoRequest {
  prompt: string;
  aspectRatio?: string;
  model?: string;
  resolution?: string;
  durationSeconds?: number;
  outputsCount?: number;
  subMode?: string;
  provider?: ProviderId;
  outputPath?: string;
  accountId?: string;
  timeoutMs?: number;
  projectId?: string;
  sceneId?: string;
  sceneNumber?: number;
  sceneTitle?: string;
  referenceImagePaths?: string[];
  startFrameImagePath?: string;
  visualModeOverride?: VisualPromptMode;
}

export type JobStatus =
  | 'QUEUED'
  | 'DISPATCHING'
  | 'GENERATING'
  | 'DOWNLOADING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface VideoJobRecord {
  jobId: string;
  batchId?: string;
  projectId?: string;
  projectCode?: string;
  sceneId?: string;
  sceneNumber?: number;
  sceneTitle?: string;
  takeNumber?: number;
  status: JobStatus;
  phase?: string;
  phaseMessage?: string;
  progressPercent: number;
  elapsedSec?: number;
  creditCost?: number;
  prompt: string;
  provider: ProviderId;
  model: VeoModelId;
  aspectRatio: AspectRatio;
  resolution: VideoResolution;
  durationSecondsTarget: number;
  outputsCount: OutputsCount;
  subMode: FlowSubMode;
  accountId?: string;
  accountEmail?: string;
  mp4Path?: string;
  mp4Paths?: string[];
  filename?: string;
  libraryItemId?: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  fileSizeBytes?: number;
  error?: string;
  errorCode?: string;
  createdAt: string;
  completedAt?: string;
  elapsedMs?: number;
}

export interface VeoResult {
  jobId: string;
  success: boolean;
  projectId?: string;
  projectCode?: string;
  sceneId?: string;
  sceneNumber?: number;
  sceneTitle?: string;
  takeNumber?: number;
  mp4Path?: string;
  mp4Paths?: string[];
  filename?: string;
  libraryItemId?: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  fileSizeBytes?: number;
  creditCost?: number;
  model: VeoModelId;
  aspectRatio: AspectRatio;
  resolution: VideoResolution;
  outputsCount: OutputsCount;
  provider: ProviderId;
  prompt: string;
  accountId?: string;
  accountEmail?: string;
  elapsedMs: number;
  error?: string;
  errorCode?: string;
}

interface WarmWorker {
  accountId: string;
  profileDir: string;
  process: ChildProcess;
  token: string;
  idleTimer: NodeJS.Timeout | null;
}

export class VeoWorkerPool extends EventEmitter {
  readonly store: AccountStore;
  readonly library: LibraryStore;
  readonly projects: ProjectStore;
  readonly bridge: ExtensionBridge;

  private providers = new Map<ProviderId, VeoProvider>();
  private hubBaseUrl = SERVER_BASE_URL;
  private warmWorkers = new Map<string, WarmWorker>();
  private busyAccounts = new Set<string>();
  private interactiveLogins = new Map<string, ChildProcess>();
  private roundRobinCursor = 0;
  private waitQueue: Array<() => void> = [];
  private jobs: VideoJobRecord[] = [];
  private cancelledJobIds = new Set<string>();
  private internalUploadWaiters = new Map<
    string,
    { destPath: string; token: string; minBytes: number; resolve: () => void; reject: (err: Error) => void }
  >();

  constructor(options?: {
    store?: AccountStore;
    library?: LibraryStore;
    projects?: ProjectStore;
    bridge?: ExtensionBridge;
    hubBaseUrl?: string;
  }) {
    super();
    ensureAppDirs();
    this.store = options?.store || new AccountStore();
    this.library = options?.library || new LibraryStore();
    this.projects = options?.projects || new ProjectStore();
    this.bridge = options?.bridge || new ExtensionBridge();
    if (options?.hubBaseUrl) {
      this.hubBaseUrl = options.hubBaseUrl;
    }

    const flowProvider = new GoogleFlowProvider();
    this.providers.set(flowProvider.id, flowProvider);

    this.loadJobs();
    this.wireBridgeEvents();
  }

  setHubBaseUrl(url: string): void {
    this.hubBaseUrl = url.replace(/\/+$/, '');
  }

  getHubBaseUrl(): string {
    return this.hubBaseUrl;
  }

  private wireBridgeEvents(): void {
    this.bridge.on('connection_changed', (ev: { accountId: string; connected: boolean }) => {
      this.emit('account_updated', ev);
      this.emit('pool_updated', this.getPoolStatus());
    });

    this.bridge.on(
      'account_meta',
      (ev: { accountId: string; email?: string; credits?: number; planTier?: string }) => {
        const acc = this.store.get(ev.accountId);
        if (!acc) return;
        if (ev.email && ev.email.includes('@') && acc.email !== ev.email) {
          this.store.update(ev.accountId, { email: ev.email });
        }
        if (typeof ev.credits === 'number' || ev.planTier) {
          this.store.updateProviderQuota(ev.accountId, 'google-flow', {
            ...(typeof ev.credits === 'number' ? { creditsRemaining: ev.credits } : {}),
            ...(ev.planTier ? { planTier: ev.planTier } : {})
          });
        }
        this.emit('account_updated', { accountId: ev.accountId });
      }
    );

    this.bridge.on(
      'progress',
      (ev: {
        accountId: string;
        jobId?: string;
        phase?: string;
        progressPercent?: number;
        message?: string;
        elapsedSec?: number;
      }) => {
        if (!ev.jobId) return;
        const job = this.getJob(ev.jobId);
        if (!job || job.status === 'COMPLETED' || job.status === 'FAILED' || job.status === 'CANCELLED') return;
        this.updateJob(ev.jobId, {
          status: ev.phase === 'GENERATING' || ev.phase === 'VIDEO_CAPTURED' ? 'GENERATING' : job.status,
          phase: ev.phase || job.phase,
          progressPercent:
            typeof ev.progressPercent === 'number'
              ? Math.max(job.progressPercent || 0, Math.min(95, ev.progressPercent))
              : job.progressPercent,
          elapsedSec: ev.elapsedSec ?? job.elapsedSec,
          phaseMessage:
            ev.message ||
            (ev.elapsedSec ? `Đang render video (${ev.elapsedSec}s)...` : job.phaseMessage)
        });
      }
    );
  }

  private loadJobs(): void {
    if (!existsSync(JOBS_FILE)) {
      this.jobs = [];
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(JOBS_FILE, 'utf-8')) as { jobs?: VideoJobRecord[] };
      const list = Array.isArray(parsed.jobs) ? parsed.jobs : [];
      this.jobs = list.slice(0, 200).map((j) => {
        if (j.status !== 'COMPLETED' && j.status !== 'FAILED' && j.status !== 'CANCELLED') {
          return {
            ...j,
            status: 'FAILED',
            progressPercent: j.progressPercent || 0,
            error: 'Tiến trình Hub đã khởi động lại khi job đang chạy.',
            completedAt: new Date().toISOString()
          };
        }
        return {
          ...j,
          progressPercent: j.status === 'COMPLETED' ? 100 : j.progressPercent || 0
        };
      });
    } catch {
      this.jobs = [];
    }
  }

  private saveJobs(): void {
    try {
      ensureAppDirs();
      const tmp = `${JOBS_FILE}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, jobs: this.jobs.slice(0, 200) }, null, 2), 'utf-8');
      renameSync(tmp, JOBS_FILE);
    } catch {
      // Non-fatal
    }
  }

  getJobs(limit = 50, batchId?: string): VideoJobRecord[] {
    const filtered = batchId ? this.jobs.filter((j) => j.batchId === batchId) : this.jobs;
    return filtered.slice(0, limit);
  }

  getJob(jobId: string): VideoJobRecord | undefined {
    return this.jobs.find((j) => j.jobId === jobId);
  }

  async cancelJob(jobId: string): Promise<VideoJobRecord | null> {
    const job = this.getJob(jobId);
    if (!job) return null;
    if (job.status === 'COMPLETED' || job.status === 'FAILED' || job.status === 'CANCELLED') {
      return job;
    }

    this.cancelledJobIds.add(jobId);
    if (job.accountId && this.bridge.isConnected(job.accountId)) {
      this.bridge.sendCommand(job.accountId, 'CANCEL_JOB', { jobId }, 5000).catch(() => {});
    }

    this.updateJob(jobId, {
      status: 'CANCELLED',
      phase: 'CANCELLED',
      phaseMessage: 'Đã hủy bởi người dùng.',
      error: 'Job đã bị hủy bởi người dùng.',
      errorCode: 'CANCELLED',
      completedAt: new Date().toISOString()
    });
    this.emit('pool_updated', this.getPoolStatus());
    return this.getJob(jobId) || job;
  }

  clearFinishedJobs(scope: 'failed' | 'all' = 'failed'): { removed: number; remaining: number } {
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((j) => {
      if (scope === 'all') {
        return j.status !== 'COMPLETED' && j.status !== 'FAILED' && j.status !== 'CANCELLED';
      }
      return j.status !== 'FAILED' && j.status !== 'CANCELLED';
    });
    const removed = before - this.jobs.length;
    if (removed > 0) {
      this.saveJobs();
      this.emit('pool_updated', this.getPoolStatus());
    }
    return { removed, remaining: this.jobs.length };
  }

  private pushJob(job: VideoJobRecord): void {
    this.jobs.unshift(job);
    if (this.jobs.length > 200) {
      this.jobs.length = 200;
    }
    this.saveJobs();
    this.emit('job_updated', job);
    this.emit('pool_updated', this.getPoolStatus());
  }

  private updateJob(jobId: string, patch: Partial<VideoJobRecord>): void {
    const found = this.jobs.find((j) => j.jobId === jobId);
    if (found) {
      Object.assign(found, patch);
      this.saveJobs();
      this.emit('job_updated', found);
    }
  }

  getAccountRuntimeState(accountId: string) {
    const ext = this.bridge.getSessionInfo(accountId);
    return {
      busy: this.busyAccounts.has(accountId),
      warm: this.warmWorkers.has(accountId),
      loggingIn: this.interactiveLogins.has(accountId),
      extConnected: this.bridge.isConnected(accountId),
      extInfo: ext
    };
  }

  getPoolStatus() {
    const all = this.store.list();
    const active = this.store.getActiveAccounts('google-flow');
    const activeJobs = this.jobs.filter(
      (j) => j.status !== 'COMPLETED' && j.status !== 'FAILED' && j.status !== 'CANCELLED'
    ).length;

    let totalFlowCredits = 0;
    let measuredCreditAccounts = 0;
    for (const acc of all) {
      const c = acc.quotas?.['google-flow']?.creditsRemaining;
      if (typeof c === 'number') {
        totalFlowCredits += c;
        measuredCreditAccounts++;
      }
    }

    return {
      totalAccounts: all.length,
      activeAccounts: active.length,
      needLoginAccounts: all.filter((a) => a.status === 'NEED_LOGIN').length,
      exhaustedAccounts: all.filter((a) => a.status === 'QUOTA_EXHAUSTED').length,
      totalFlowCredits,
      measuredCreditAccounts,
      busyWorkers: this.busyAccounts.size,
      warmWorkers: this.warmWorkers.size,
      connectedExtensions: this.bridge.getConnectedCount(),
      queuedTasks: this.waitQueue.length,
      activeJobs,
      maxParallelCapacity: active.length
    };
  }

  async closeWorker(accountId: string): Promise<void> {
    const worker = this.warmWorkers.get(accountId);
    if (!worker) return;
    this.warmWorkers.delete(accountId);
    if (worker.idleTimer) clearTimeout(worker.idleTimer);
    this.bridge.disconnectAccount(accountId);
    try {
      if (!worker.process.killed) {
        worker.process.kill();
      }
    } catch {
      // Ignore
    }
    BrowserDriver.cleanupStaleLocks(worker.profileDir);
    this.emit('pool_updated', this.getPoolStatus());
  }

  async closeAllWorkers(): Promise<void> {
    const ids = Array.from(this.warmWorkers.keys());
    await Promise.allSettled(ids.map((id) => this.closeWorker(id)));
    for (const [accountId, child] of this.interactiveLogins.entries()) {
      this.interactiveLogins.delete(accountId);
      try {
        if (!child.killed) child.kill();
      } catch {
        // Ignore
      }
    }
  }

  async startInteractiveLogin(accountId: string): Promise<GoogleAccount> {
    const acc = this.store.get(accountId);
    if (!acc) throw new Error(`Không tìm thấy tài khoản: ${accountId}`);
    if (this.busyAccounts.has(accountId)) {
      throw new Error('Tài khoản đang bận tạo video. Vui lòng đợi xong trước khi mở đăng nhập.');
    }

    await this.closeWorker(accountId);
    const existingLogin = this.interactiveLogins.get(accountId);
    if (existingLogin && !existingLogin.killed) {
      return acc;
    }

    const token = this.bridge.issueToken(accountId);
    const child = BrowserDriver.spawnProfileBrowser({
      profileDir: acc.profileDir,
      engine: acc.browserEngine,
      hubBaseUrl: this.hubBaseUrl,
      accountId,
      token,
      mode: 'login'
    });

    this.interactiveLogins.set(accountId, child);
    this.emit('account_updated', { accountId });

    child.on('exit', () => {
      this.interactiveLogins.delete(accountId);
      this.bridge.disconnectAccount(accountId);
      BrowserDriver.cleanupStaleLocks(acc.profileDir);
      const latest = this.store.get(accountId);
      if (latest) {
        this.store.update(accountId, {
          status: 'ACTIVE',
          lastError: undefined,
          cooldownUntil: undefined
        });
      }
      this.emit('account_updated', { accountId });
    });

    return this.store.get(accountId) || acc;
  }

  private async ensureWarmWorkerConnected(
    account: GoogleAccount,
    provider: VeoProvider
  ): Promise<WarmWorker> {
    const existing = this.warmWorkers.get(account.id);
    if (existing) {
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer);
        existing.idleTimer = null;
      }
      if (!existing.process.killed && existing.process.exitCode === null) {
        if (!this.bridge.isConnected(account.id)) {
          await this.bridge.waitForConnection(account.id, 15000);
        }
        return existing;
      }
      await this.closeWorker(account.id);
    }

    const token = this.bridge.issueToken(account.id);
    const child = BrowserDriver.spawnProfileBrowser({
      profileDir: account.profileDir,
      engine: account.browserEngine,
      hubBaseUrl: this.hubBaseUrl,
      accountId: account.id,
      token,
      mode: 'worker',
      targetUrl: provider.entryUrl
    });

    const worker: WarmWorker = {
      accountId: account.id,
      profileDir: account.profileDir,
      process: child,
      token,
      idleTimer: null
    };

    child.on('exit', () => {
      if (this.warmWorkers.get(account.id) === worker) {
        if (worker.idleTimer) clearTimeout(worker.idleTimer);
        this.warmWorkers.delete(account.id);
        this.bridge.disconnectAccount(account.id);
        this.emit('pool_updated', this.getPoolStatus());
      }
    });

    this.warmWorkers.set(account.id, worker);

    try {
      await this.bridge.waitForConnection(account.id, 30000);
      await new Promise((r) => setTimeout(r, 2500));
    } catch (err) {
      await this.closeWorker(account.id);
      throw err;
    }

    this.emit('pool_updated', this.getPoolStatus());
    return worker;
  }

  private scheduleIdleClose(worker: WarmWorker): void {
    if (worker.idleTimer) clearTimeout(worker.idleTimer);
    worker.idleTimer = setTimeout(() => {
      if (!this.busyAccounts.has(worker.accountId)) {
        this.closeWorker(worker.accountId).catch(() => {});
      }
    }, WORKER_IDLE_TTL_MS);
  }

  async checkAccountHealth(accountId: string) {
    const acc = this.store.get(accountId);
    if (!acc) throw new Error(`Không tìm thấy tài khoản: ${accountId}`);
    if (this.busyAccounts.has(accountId) || this.interactiveLogins.has(accountId)) {
      throw new Error('Tài khoản đang bận hoặc đang mở cửa sổ đăng nhập.');
    }

    const provider = this.providers.get('google-flow')!;
    this.busyAccounts.add(accountId);
    try {
      const worker = await this.ensureWarmWorkerConnected(acc, provider);
      const res = await provider.checkHealth({ accountId, bridge: this.bridge });
      this.scheduleIdleClose(worker);

      if (typeof res.credits === 'number' || res.planTier) {
        this.store.updateProviderQuota(accountId, 'google-flow', {
          ...(typeof res.credits === 'number' ? { creditsRemaining: res.credits } : {}),
          ...(res.planTier ? { planTier: res.planTier } : {})
        });
      }

      const updated = this.store.update(accountId, {
        status:
          res.status === 'NEED_LOGIN'
            ? 'NEED_LOGIN'
            : res.status === 'REGION_BLOCKED'
              ? 'REGION_BLOCKED'
              : res.status,
        email: res.email || acc.email,
        lastError: res.status === 'ACTIVE' ? undefined : res.message
      });

      this.emit('account_updated', { accountId });
      return { ...res, account: updated };
    } finally {
      this.busyAccounts.delete(accountId);
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  async checkAllAccountsHealth(concurrency = 2): Promise<{
    total: number;
    active: number;
    needLogin: number;
    errors: number;
    results: Array<{
      accountId: string;
      label: string;
      email: string;
      status: string;
      credits?: number | null;
      message: string;
    }>;
  }> {
    const all = this.store.list();
    const results: Array<{
      accountId: string;
      label: string;
      email: string;
      status: string;
      credits?: number | null;
      message: string;
    }> = new Array(all.length);

    let cursor = 0;
    const workers = Math.max(1, Math.min(concurrency, all.length || 1));

    const run = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= all.length) break;
        const acc = all[idx];
        try {
          const res = await this.checkAccountHealth(acc.id);
          results[idx] = {
            accountId: acc.id,
            label: acc.label,
            email: res.account?.email || acc.email,
            status: res.status,
            credits: res.credits ?? res.account?.quotas?.['google-flow']?.creditsRemaining ?? null,
            message: res.message
          };
        } catch (err) {
          results[idx] = {
            accountId: acc.id,
            label: acc.label,
            email: acc.email,
            status: 'ERROR',
            credits: null,
            message: err instanceof Error ? err.message : String(err)
          };
        } finally {
          await this.closeWorker(acc.id);
        }
      }
    };

    await Promise.all(Array.from({ length: workers }, () => run()));

    return {
      total: all.length,
      active: results.filter((r) => r?.status === 'ACTIVE').length,
      needLogin: results.filter((r) => r?.status === 'NEED_LOGIN').length,
      errors: results.filter((r) => r?.status === 'ERROR').length,
      results
    };
  }

  async inspectAccountPage(
    accountId: string,
    openSettings = true,
    clickLatestVideo = false,
    probeVisualModes = false
  ) {
    const acc = this.store.get(accountId);
    if (!acc) throw new Error(`Không tìm thấy tài khoản: ${accountId}`);
    if (this.busyAccounts.has(accountId) || this.interactiveLogins.has(accountId)) {
      throw new Error('Tài khoản đang được sử dụng.');
    }

    const provider = this.providers.get('google-flow')!;
    this.busyAccounts.add(accountId);
    try {
      const worker = await this.ensureWarmWorkerConnected(acc, provider);
      const inspection = await provider.inspectPage(
        { accountId, bridge: this.bridge },
        { openSettings, clickLatestVideo, probeVisualModes }
      );
      this.scheduleIdleClose(worker);
      return inspection;
    } finally {
      this.busyAccounts.delete(accountId);
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  private async acquireAccount(
    providerId: ProviderId,
    preferredAccountId?: string,
    excludeIds = new Set<string>()
  ): Promise<GoogleAccount> {
    while (true) {
      const active = this.store
        .getActiveAccounts(providerId)
        .filter((a) => !excludeIds.has(a.id) && !this.interactiveLogins.has(a.id));

      if (active.length === 0) {
        if (preferredAccountId) {
          const single = this.store.get(preferredAccountId);
          if (!single) throw new Error(`Tài khoản ${preferredAccountId} không tồn tại.`);
          throw new Error(
            `Tài khoản ${single.email} hiện không khả dụng cho ${providerId} (${single.status}).`
          );
        }
        throw new Error(
          'Không có tài khoản Google nào khả dụng (ACTIVE & còn quota). Hãy đăng nhập hoặc Reset Quota trong app.'
        );
      }

      if (preferredAccountId) {
        const target = active.find((a) => a.id === preferredAccountId);
        if (!target) {
          throw new Error(`Tài khoản chỉ định (${preferredAccountId}) không khả dụng hoặc hết quota.`);
        }
        if (!this.busyAccounts.has(target.id)) {
          this.busyAccounts.add(target.id);
          return target;
        }
      } else {
        const freeAccounts = active.filter((a) => !this.busyAccounts.has(a.id));
        if (freeAccounts.length > 0) {
          const warmFree = freeAccounts.find((a) => this.warmWorkers.has(a.id));
          if (warmFree && freeAccounts.length === 1) {
            this.busyAccounts.add(warmFree.id);
            return warmFree;
          }
          const picked = freeAccounts[this.roundRobinCursor % freeAccounts.length];
          this.roundRobinCursor = (this.roundRobinCursor + 1) % 1000000;
          this.busyAccounts.add(picked.id);
          return picked;
        }
      }

      await new Promise<void>((resolve) => {
        this.waitQueue.push(resolve);
      });
    }
  }

  private releaseAccount(accountId: string): void {
    this.busyAccounts.delete(accountId);
    this.emit('pool_updated', this.getPoolStatus());
    const next = this.waitQueue.shift();
    if (next) next();
  }

  handleInternalVideoUpload(jobId: string, token: string, body: Buffer, minBytes = 10 * 1024): { ok: boolean; error?: string } {
    const waiter = this.internalUploadWaiters.get(jobId);
    if (!waiter) {
      return { ok: false, error: 'Không có phiên upload hợp lệ cho job này.' };
    }
    if (waiter.token !== token) {
      return { ok: false, error: 'Token upload không hợp lệ.' };
    }
    const threshold = waiter.minBytes || minBytes;
    if (!body || body.length < threshold) {
      waiter.reject(new Error(`Dữ liệu upload quá nhỏ (${body?.length || 0} bytes).`));
      this.internalUploadWaiters.delete(jobId);
      return { ok: false, error: 'File upload quá nhỏ.' };
    }

    try {
      mkdirSync(path.dirname(waiter.destPath), { recursive: true });
      const partPath = `${waiter.destPath}.part`;
      writeFileSync(partPath, body);
      renameSync(partPath, waiter.destPath);
      this.internalUploadWaiters.delete(jobId);
      waiter.resolve();
      return { ok: true };
    } catch (err) {
      this.internalUploadWaiters.delete(jobId);
      waiter.reject(err instanceof Error ? err : new Error(String(err)));
      return { ok: false, error: 'Lỗi ghi file xuống ổ đĩa.' };
    }
  }

  private async saveOutcomeImageToDisk(
    accountId: string,
    uploadKey: string,
    imageUrl: string,
    destPath: string
  ): Promise<void> {
    if (imageUrl.startsWith('data:image/')) {
      const idx = imageUrl.indexOf('base64,');
      if (idx !== -1) {
        const buf = Buffer.from(imageUrl.slice(idx + 7), 'base64');
        if (buf.length >= 1024) {
          mkdirSync(path.dirname(destPath), { recursive: true });
          const part = `${destPath}.part`;
          writeFileSync(part, buf);
          renameSync(part, destPath);
          return;
        }
      }
    }

    if (imageUrl.startsWith('http://') || imageUrl.startsWith('https://')) {
      try {
        const res = await fetch(imageUrl);
        if (res.ok) {
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('image/')) {
            const buf = Buffer.from(await res.arrayBuffer());
            const isPng = buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
            const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
            const isWebp = buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
            if (buf.length >= 2048 && (isPng || isJpg || isWebp)) {
              mkdirSync(path.dirname(destPath), { recursive: true });
              const part = `${destPath}.part`;
              writeFileSync(part, buf);
              renameSync(part, destPath);
              return;
            }
          }
        }
      } catch {
        // Fallback to browser-authenticated fetch
      }
    }

    const token = crypto.randomBytes(12).toString('hex');
    const uploadUrl = `${this.hubBaseUrl}/api/internal/upload-image/${encodeURIComponent(uploadKey)}?token=${encodeURIComponent(token)}`;
    const uploadDone = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.internalUploadWaiters.delete(uploadKey);
        reject(new Error('Timeout chờ Chrome Extension tải ảnh mẫu về Hub.'));
      }, 45000);
      this.internalUploadWaiters.set(uploadKey, {
        destPath,
        token,
        minBytes: 1024,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
    });

    await this.bridge.sendCommand(
      accountId,
      'FETCH_AND_UPLOAD_IMAGE',
      { imageUrl, uploadUrl },
      50000
    );
    await uploadDone;
  }

  private async saveOutcomeVideoToDisk(
    accountId: string,
    uploadKey: string,
    videoUrl: string,
    destPath: string
  ): Promise<void> {
    if (videoUrl.startsWith('http://') || videoUrl.startsWith('https://')) {
      try {
        await downloadVideoToFile(videoUrl, destPath);
        return;
      } catch {
        // Fallback to browser-authenticated fetch inside Chrome Extension
      }
    }

    const token = crypto.randomBytes(12).toString('hex');
    const uploadUrl = `${this.hubBaseUrl}/api/internal/upload-video/${encodeURIComponent(uploadKey)}?token=${encodeURIComponent(token)}`;

    const uploadDone = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.internalUploadWaiters.delete(uploadKey);
        reject(new Error('Timeout chờ Chrome Extension tải và gửi file MP4 về Hub.'));
      }, 60000);

      this.internalUploadWaiters.set(uploadKey, {
        destPath,
        token,
        minBytes: 10 * 1024,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
    });

    await this.bridge.sendCommand(
      accountId,
      'FETCH_AND_UPLOAD_VIDEO',
      { videoUrl, uploadUrl },
      65000
    );
    await uploadDone;
  }

  private createJobRecord(req: VeoRequest, batchId?: string): VideoJobRecord {
    const jobId = `veo_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const settings = loadSettings();
    const project = req.projectId ? this.projects.get(req.projectId) : undefined;
    const scene =
      project && (req.sceneId || typeof req.sceneNumber === 'number')
        ? this.projects.findScene(project.id, req.sceneId || (req.sceneNumber as number))
        : undefined;

    const providerId: ProviderId = req.provider || 'google-flow';
    const model = normalizeVeoModel(req.model || scene?.model || project?.defaultModel || settings.defaultModel);
    const aspectRatio = normalizeAspectRatio(
      req.aspectRatio || scene?.aspectRatio || project?.defaultAspectRatio || settings.defaultAspectRatio
    );
    const resolution = normalizeResolution(
      req.resolution || scene?.resolution || project?.defaultResolution || settings.defaultResolution
    );
    const durationSecondsTarget = normalizeDurationSeconds(
      req.durationSeconds ?? scene?.durationSeconds ?? project?.defaultDurationSeconds ?? settings.defaultDurationSeconds
    );
    const outputsCount = normalizeOutputsCount(
      req.outputsCount ?? project?.defaultOutputsCount ?? settings.defaultOutputsCount
    );
    const subMode = normalizeSubMode(req.subMode || scene?.subMode || project?.defaultSubMode || settings.defaultSubMode);
    const cleanPrompt = sanitizeVideoPrompt(req.prompt || scene?.prompt || '');
    const sceneNumber = req.sceneNumber ?? scene?.sceneNumber;
    const sceneTitle = req.sceneTitle || scene?.title;

    const job: VideoJobRecord = {
      jobId,
      batchId,
      projectId: project?.id || req.projectId,
      projectCode: project?.code,
      sceneId: scene?.id || req.sceneId,
      sceneNumber,
      sceneTitle,
      status: 'QUEUED',
      phase: 'QUEUED',
      phaseMessage:
        sceneNumber !== undefined
          ? `S${String(sceneNumber).padStart(2, '0')} đang chờ tài khoản khả dụng...`
          : 'Đang chờ tài khoản khả dụng...',
      progressPercent: 2,
      prompt: cleanPrompt,
      provider: providerId,
      model,
      aspectRatio,
      resolution,
      durationSecondsTarget,
      outputsCount,
      subMode,
      createdAt: new Date().toISOString()
    };

    this.pushJob(job);
    if (project && scene) {
      this.projects.markSceneJobState(project.id, scene.id, 'QUEUED', jobId);
      this.emit('project_updated', { projectId: project.id, sceneId: scene.id });
    }
    return job;
  }

  private async runJobInternal(
    job: VideoJobRecord,
    req: VeoRequest
  ): Promise<VeoResult> {
    const startMs = Date.now();
    const timeoutMs = req.timeoutMs || 240000;
    const provider = this.providers.get(job.provider);

    if (!job.prompt) {
      const err = 'Prompt tạo video không được để trống.';
      this.updateJob(job.jobId, {
        status: 'FAILED',
        phase: 'FAILED',
        progressPercent: 0,
        error: err,
        completedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startMs
      });
      return {
        jobId: job.jobId,
        success: false,
        model: job.model,
        aspectRatio: job.aspectRatio,
        resolution: job.resolution,
        outputsCount: job.outputsCount,
        provider: job.provider,
        prompt: req.prompt,
        elapsedMs: Date.now() - startMs,
        error: err
      };
    }

    if (!provider) {
      const err = `Provider ${job.provider} chưa được triển khai.`;
      this.updateJob(job.jobId, {
        status: 'FAILED',
        phase: 'FAILED',
        progressPercent: 0,
        error: err,
        completedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startMs
      });
      return {
        jobId: job.jobId,
        success: false,
        model: job.model,
        aspectRatio: job.aspectRatio,
        resolution: job.resolution,
        outputsCount: job.outputsCount,
        provider: job.provider,
        prompt: job.prompt,
        elapsedMs: Date.now() - startMs,
        error: err
      };
    }

    // Resolve visual consistency attachments (Start Frame via FFmpeg OR Reference Ingredients + Optimized Prompt)
    let startFrameImage: FlowReferenceMedia | undefined;
    let referenceImages: FlowReferenceMedia[] | undefined;
    let effectivePrompt = job.prompt;
    let effectiveSubMode = job.subMode;

    if (job.projectId) {
      const proj = this.projects.get(job.projectId);
      const scene =
        proj && (job.sceneId || typeof job.sceneNumber === 'number')
          ? this.projects.findScene(proj.id, job.sceneId || (job.sceneNumber as number))
          : undefined;

      if (proj && scene) {
        // 1. Check FFmpeg Start-Frame continuity from parent scene
        if (typeof scene.continuityFromScene === 'number') {
          const parentScene = this.projects.findScene(proj.id, scene.continuityFromScene);
          const parentTakeId =
            parentScene?.selectedTakeId ||
            (parentScene?.takeIds?.length ? parentScene.takeIds[parentScene.takeIds.length - 1] : undefined);
          const parentLib = parentTakeId ? this.library.get(parentTakeId) : undefined;
          if (!parentLib || !existsSync(parentLib.mp4Path)) {
            const errMsg = `Cảnh S${String(scene.sceneNumber).padStart(2, '0')} yêu cầu nối frame cuối từ cảnh S${String(scene.continuityFromScene).padStart(2, '0')} nhưng cảnh cha chưa có video MP4 hợp lệ.`;
            this.updateJob(job.jobId, {
              status: 'FAILED',
              phase: 'FAILED',
              progressPercent: 0,
              error: errMsg,
              errorCode: 'MISSING_CONTINUITY_SOURCE',
              completedAt: new Date().toISOString(),
              elapsedMs: Date.now() - startMs
            });
            this.projects.markSceneJobState(proj.id, scene.id, 'FAILED', undefined, errMsg);
            this.emit('project_updated', { projectId: proj.id, sceneId: scene.id });
            return {
              jobId: job.jobId,
              success: false,
              projectId: proj.id,
              sceneId: scene.id,
              sceneNumber: scene.sceneNumber,
              sceneTitle: scene.title,
              model: job.model,
              aspectRatio: job.aspectRatio,
              resolution: job.resolution,
              outputsCount: job.outputsCount,
              provider: job.provider,
              prompt: job.prompt,
              elapsedMs: Date.now() - startMs,
              error: errMsg,
              errorCode: 'MISSING_CONTINUITY_SOURCE'
            };
          }
          const startAssetKey = `_start_S${String(scene.sceneNumber).padStart(2, '0')}`;
          const pngDest = path.resolve(getProjectAssetsDir(proj), `${startAssetKey}.png`);
          await extractLastFramePng(parentLib.mp4Path, pngDest);
          startFrameImage = {
            url: `${this.hubBaseUrl}/api/projects/${encodeURIComponent(proj.id)}/assets/${encodeURIComponent(startAssetKey)}/image`,
            filename: `${startAssetKey}.png`
          };
          effectiveSubMode = 'frames';
        }

        // 2. Otherwise resolve Reference Images (Thành phần / Ingredients up to 3 images)
        if (!startFrameImage && Array.isArray(scene.referenceIds) && scene.referenceIds.length > 0) {
          const resolvedRefs: FlowReferenceMedia[] = [];
          for (const refId of scene.referenceIds) {
            if (resolvedRefs.length >= 3) break;
            const asset = proj.assets.find((a) => a.id === refId);
            if (asset?.imagePath && existsSync(asset.imagePath)) {
              resolvedRefs.push({
                url: `${this.hubBaseUrl}/api/projects/${encodeURIComponent(proj.id)}/assets/${encodeURIComponent(asset.id)}/image`,
                filename: path.basename(asset.imagePath)
              });
            }
          }
          if (resolvedRefs.length > 0) {
            referenceImages = resolvedRefs;
            effectiveSubMode = 'ingredients';
          }
        }

        const compiled = compileScenePrompt({
          scene,
          project: proj,
          hasReferenceImages: Boolean(referenceImages && referenceImages.length > 0),
          hasStartFrame: Boolean(startFrameImage),
          modeOverride: req.visualModeOverride
        });
        effectivePrompt = compiled.prompt;
      }
    }

    const failedAccountIds = new Set<string>();
    const activeTotal = this.store.getActiveAccounts(job.provider).length;
    const maxAttempts = req.accountId ? 1 : Math.min(3, Math.max(1, activeTotal));
    let lastError = 'Không thể tạo video Veo.';
    let lastErrorCode = 'UNKNOWN';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.cancelledJobIds.has(job.jobId)) {
        lastError = 'Job đã bị hủy bởi người dùng.';
        lastErrorCode = 'CANCELLED';
        break;
      }
      let account: GoogleAccount | null = null;
      try {
        account = await this.acquireAccount(job.provider, req.accountId, failedAccountIds);
        if (this.cancelledJobIds.has(job.jobId)) {
          throw new VeoProviderError('Job đã bị hủy bởi người dùng.', 'CANCELLED');
        }
        this.updateJob(job.jobId, {
          status: 'DISPATCHING',
          phase: 'DISPATCHING',
          progressPercent: 6,
          phaseMessage: `Đang mở trình duyệt cho ${account.email}...`,
          accountId: account.id,
          accountEmail: account.email
        });
        if (job.projectId && job.sceneId) {
          this.projects.markSceneJobState(job.projectId, job.sceneId, 'RUNNING', job.jobId);
          this.emit('project_updated', { projectId: job.projectId, sceneId: job.sceneId });
        }

        const worker = await this.ensureWarmWorkerConnected(account, provider);

        this.updateJob(job.jobId, {
          status: 'GENERATING',
          phase: 'OPENING_PROJECT',
          progressPercent: 10,
          phaseMessage: `Đang gửi prompt lên ${provider.displayName}...`
        });

        const outcome = await provider.generateTextToVideo(
          { accountId: account.id, bridge: this.bridge },
          {
            jobId: job.jobId,
            prompt: effectivePrompt,
            model: job.model,
            aspectRatio: job.aspectRatio,
            resolution: job.resolution,
            durationSeconds: job.durationSecondsTarget,
            outputsCount: job.outputsCount,
            subMode: effectiveSubMode,
            referenceImages,
            startFrameImage,
            timeoutMs
          }
        );

        if (typeof outcome.detectedCredits === 'number') {
          this.store.updateProviderQuota(account.id, job.provider, {
            creditsRemaining: outcome.detectedCredits
          });
        }

        this.updateJob(job.jobId, {
          status: 'DOWNLOADING',
          phase: 'DOWNLOADING',
          progressPercent: 94,
          creditCost: outcome.estimatedCost,
          phaseMessage: 'Đang tải file MP4 về máy...'
        });

        const settings = loadSettings();
        const project = job.projectId ? this.projects.get(job.projectId) : undefined;
        const scene =
          project && (job.sceneId || typeof job.sceneNumber === 'number')
            ? this.projects.findScene(project.id, job.sceneId || (job.sceneNumber as number))
            : undefined;
        const videoUrls =
          Array.isArray(outcome.videoUrls) && outcome.videoUrls.length > 0
            ? outcome.videoUrls
            : [outcome.videoUrl];

        const savedPaths: string[] = [];
        const savedLibItems: VideoLibraryItem[] = [];
        let primaryMeta: Awaited<ReturnType<typeof readMp4Metadata>> | null = null;
        let recordedTakeNumber: number | undefined;

        const baseTakeNumber =
          project && scene
            ? this.projects.getNextTakeNumber(project.id, scene.id)
            : project
              ? 1
              : undefined;

        for (let i = 0; i < videoUrls.length; i++) {
          let mp4Path: string;
          let actualTakeNumber = baseTakeNumber;

          if (req.outputPath) {
            mp4Path =
              i === 0
                ? path.resolve(req.outputPath)
                : path.resolve(
                    path.dirname(req.outputPath),
                    `${path.basename(req.outputPath, '.mp4')}_${i + 1}.mp4`
                  );
            mkdirSync(path.dirname(mp4Path), { recursive: true });
          } else if (project) {
            const built = buildSceneFilePath(
              project,
              {
                sceneNumber: job.sceneNumber ?? scene?.sceneNumber ?? 1,
                title: job.sceneTitle || scene?.title
              },
              baseTakeNumber || 1,
              i
            );
            mp4Path = built.mp4Path;
            actualTakeNumber = built.takeNumber;
          } else if (typeof job.sceneNumber === 'number') {
            const sNum = String(Math.max(1, Math.round(job.sceneNumber))).padStart(2, '0');
            const titleSlug = slugifySafe(job.sceneTitle || 'Scene', 28);
            const suffix = videoUrls.length > 1 ? `_${i + 1}` : '';
            mp4Path = path.resolve(settings.outputDir, `S${sNum}_${titleSlug}_${job.jobId}${suffix}.mp4`);
          } else {
            const suffix = videoUrls.length > 1 ? `_${i + 1}` : '';
            mp4Path = path.resolve(settings.outputDir, `${job.jobId}${suffix}.mp4`);
          }

          if (recordedTakeNumber === undefined && actualTakeNumber !== undefined) {
            recordedTakeNumber = actualTakeNumber;
          }

          await this.saveOutcomeVideoToDisk(account.id, `${job.jobId}_${i}`, videoUrls[i], mp4Path);
          const meta = await readMp4Metadata(mp4Path);
          if (!meta.valid) {
            throw new VeoProviderError('File tải về không đúng định dạng MP4 hợp lệ.', 'UNKNOWN');
          }
          if (!primaryMeta) primaryMeta = meta;
          savedPaths.push(mp4Path);

          const latestAcc = this.store.get(account.id) || account;
          const sceneNumVal = job.sceneNumber ?? scene?.sceneNumber;
          const sceneTitleVal = job.sceneTitle || scene?.title;
          const shotTag =
            typeof sceneNumVal === 'number' ? `S${String(sceneNumVal).padStart(2, '0')}` : '';

          const itemTitle = project
            ? `${shotTag}${sceneTitleVal ? ` · ${sceneTitleVal}` : ''} (Take ${actualTakeNumber || 1}${videoUrls.length > 1 ? ` · #${i + 1}` : ''})`
            : shotTag
              ? `${shotTag}${sceneTitleVal ? ` · ${sceneTitleVal}` : ''}`
              : (videoUrls.length > 1 ? `[#${i + 1}] ` : '') +
                job.prompt.slice(0, 68) +
                (job.prompt.length > 68 ? '...' : '');

          const libItem = this.library.add({
            jobId: job.jobId,
            title: itemTitle,
            prompt: job.prompt,
            provider: job.provider,
            model: job.model,
            aspectRatio: job.aspectRatio,
            mp4Path,
            filename: path.basename(mp4Path),
            fileSizeBytes: meta.fileSizeBytes,
            durationSeconds: meta.durationSeconds,
            width: meta.width,
            height: meta.height,
            accountId: account.id,
            accountEmail: latestAcc.email,
            projectId: project?.id,
            projectCode: project?.code,
            projectName: project?.name,
            sceneId: scene?.id,
            sceneNumber: sceneNumVal,
            sceneTitle: sceneTitleVal,
            takeNumber: actualTakeNumber
          });
          savedLibItems.push(libItem);
          this.emit('library_updated', libItem);

          if (project && scene) {
            this.projects.recordSceneTake(project.id, scene.id, libItem.id, i === 0);
            this.emit('project_updated', { projectId: project.id, sceneId: scene.id });
          }
        }

        this.scheduleIdleClose(worker);
        const elapsedMs = Date.now() - startMs;
        const latestAcc = this.store.get(account.id) || account;
        this.store.recordSuccess(account.id, job.provider, outcome.estimatedCost);
        this.emit('account_updated', { accountId: account.id });

        const primaryPath = savedPaths[0];
        const primaryLib = savedLibItems[0];

        this.updateJob(job.jobId, {
          status: 'COMPLETED',
          phase: 'COMPLETED',
          progressPercent: 100,
          phaseMessage: `Hoàn tất (${savedPaths.length} clip)!`,
          takeNumber: recordedTakeNumber,
          mp4Path: primaryPath,
          mp4Paths: savedPaths,
          filename: path.basename(primaryPath),
          libraryItemId: primaryLib?.id,
          durationSeconds: primaryMeta?.durationSeconds,
          width: primaryMeta?.width,
          height: primaryMeta?.height,
          fileSizeBytes: primaryMeta?.fileSizeBytes,
          completedAt: new Date().toISOString(),
          elapsedMs
        });

        return {
          jobId: job.jobId,
          success: true,
          projectId: project?.id || job.projectId,
          projectCode: project?.code || job.projectCode,
          sceneId: scene?.id || job.sceneId,
          sceneNumber: job.sceneNumber ?? scene?.sceneNumber,
          sceneTitle: job.sceneTitle || scene?.title,
          takeNumber: recordedTakeNumber,
          mp4Path: primaryPath,
          mp4Paths: savedPaths,
          filename: path.basename(primaryPath),
          libraryItemId: primaryLib?.id,
          durationSeconds: primaryMeta?.durationSeconds,
          width: primaryMeta?.width,
          height: primaryMeta?.height,
          fileSizeBytes: primaryMeta?.fileSizeBytes,
          creditCost: outcome.estimatedCost,
          model: job.model,
          aspectRatio: job.aspectRatio,
          resolution: job.resolution,
          outputsCount: job.outputsCount,
          provider: job.provider,
          prompt: job.prompt,
          accountId: account.id,
          accountEmail: latestAcc.email,
          elapsedMs
        };
      } catch (err) {
        const providerErr =
          err instanceof VeoProviderError
            ? err
            : new VeoProviderError(err instanceof Error ? err.message : String(err), 'UNKNOWN');

        lastError = providerErr.message;
        lastErrorCode = providerErr.code;

        if (account) {
          failedAccountIds.add(account.id);

          if (providerErr.code === 'QUOTA_EXHAUSTED') {
            this.store.markQuotaExhausted(account.id, job.provider, lastError, 60 * 60 * 1000);
          } else if (providerErr.code === 'RATE_LIMITED') {
            this.store.recordFailure(account.id, lastError, 'RATE_LIMITED', 5 * 60 * 1000);
          } else if (providerErr.code === 'NEED_LOGIN') {
            await this.closeWorker(account.id);
            this.store.recordFailure(account.id, lastError, 'NEED_LOGIN');
          } else if (providerErr.code === 'REGION_BLOCKED') {
            await this.closeWorker(account.id);
            this.store.recordFailure(account.id, lastError, 'REGION_BLOCKED');
          } else if (providerErr.code !== 'POLICY_VIOLATION' && providerErr.code !== 'CANCELLED') {
            await this.closeWorker(account.id);
            this.store.recordFailure(account.id, lastError, undefined, 30 * 1000);
          }

          this.emit('account_updated', { accountId: account.id });
        }

        if (!providerErr.retryableOnAnotherAccount) {
          break;
        }
      } finally {
        if (account) {
          this.releaseAccount(account.id);
        }
      }
    }

    const elapsedMs = Date.now() - startMs;
    const isCancelled = this.cancelledJobIds.has(job.jobId) || lastErrorCode === 'CANCELLED';
    this.cancelledJobIds.delete(job.jobId);
    this.updateJob(job.jobId, {
      status: isCancelled ? 'CANCELLED' : 'FAILED',
      phase: isCancelled ? 'CANCELLED' : 'FAILED',
      phaseMessage: lastError,
      error: lastError,
      errorCode: lastErrorCode,
      completedAt: new Date().toISOString(),
      elapsedMs
    });

    if (job.projectId && job.sceneId) {
      this.projects.markSceneJobState(
        job.projectId,
        job.sceneId,
        isCancelled ? 'PENDING' : 'FAILED',
        undefined,
        lastError
      );
      this.emit('project_updated', { projectId: job.projectId, sceneId: job.sceneId });
    }

    return {
      jobId: job.jobId,
      success: false,
      projectId: job.projectId,
      projectCode: job.projectCode,
      sceneId: job.sceneId,
      sceneNumber: job.sceneNumber,
      sceneTitle: job.sceneTitle,
      model: job.model,
      aspectRatio: job.aspectRatio,
      resolution: job.resolution,
      outputsCount: job.outputsCount,
      provider: job.provider,
      prompt: job.prompt,
      elapsedMs,
      error: lastError,
      errorCode: lastErrorCode
    };
  }

  async generateAssetImage(
    projectId: string,
    assetId: string,
    options: { accountId?: string; aspectRatio?: '1:1' | '9:16' | '16:9'; timeoutMs?: number } = {}
  ): Promise<{ ok: boolean; assetId: string; imagePath: string; accountEmail?: string; error?: string }> {
    const project = this.projects.get(projectId);
    if (!project) throw new Error(`Không tìm thấy dự án: ${projectId}`);
    const asset = project.assets.find((a) => a.id === assetId);
    if (!asset) throw new Error(`Không tìm thấy Asset: ${assetId}`);
    if (!asset.prompt?.trim()) throw new Error(`Asset ${assetId} chưa có prompt tạo ảnh.`);

    const provider = this.providers.get('google-flow');
    if (!provider || !provider.generateImage) {
      throw new Error('Provider Google Flow chưa hỗ trợ generateImage.');
    }

    const aspectRatio =
      options.aspectRatio ||
      (asset.kind === 'location' ? project.defaultAspectRatio : '1:1');

    let baseImage: FlowReferenceMedia | undefined;
    if (asset.baseAssetId) {
      const baseAsset = project.assets.find((a) => a.id === asset.baseAssetId);
      if (baseAsset?.imagePath && existsSync(baseAsset.imagePath)) {
        baseImage = {
          url: `${this.hubBaseUrl}/api/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(baseAsset.id)}/image`,
          filename: path.basename(baseAsset.imagePath)
        };
      }
    }

    const jobKey = `img_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const destPath = path.resolve(getProjectAssetsDir(project), `${asset.id}.png`);
    const account = await this.acquireAccount('google-flow', options.accountId);
    try {
      const worker = await this.ensureWarmWorkerConnected(account, provider);
      const outcome = await provider.generateImage(
        { accountId: account.id, bridge: this.bridge },
        {
          jobId: jobKey,
          prompt: asset.prompt,
          aspectRatio,
          baseImage,
          timeoutMs: options.timeoutMs || 120000
        }
      );

      if (typeof outcome.detectedCredits === 'number') {
        this.store.updateProviderQuota(account.id, 'google-flow', {
          creditsRemaining: outcome.detectedCredits
        });
      }

      await this.saveOutcomeImageToDisk(account.id, jobKey, outcome.imageUrl, destPath);
      this.projects.setAssetImage(project.id, asset.id, destPath);
      this.scheduleIdleClose(worker);
      this.store.recordSuccess(account.id, 'google-flow', outcome.estimatedCost);
      this.emit('account_updated', { accountId: account.id });
      this.emit('project_updated', { projectId: project.id, assetId: asset.id });

      return {
        ok: true,
        assetId: asset.id,
        imagePath: destPath,
        accountEmail: account.email
      };
    } finally {
      this.releaseAccount(account.id);
    }
  }

  async runProjectScenes(
    projectId: string,
    options: {
      sceneIds?: string[];
      sceneNumbers?: number[];
      onlyIncomplete?: boolean;
      overrideResolution?: string;
      overrideModel?: string;
      overrideOutputsCount?: number;
      visualModeOverride?: VisualPromptMode;
      concurrency?: number;
      wait?: boolean;
    } = {}
  ) {
    const project = this.projects.get(projectId);
    if (!project) {
      throw new Error(`Không tìm thấy dự án: ${projectId}`);
    }

    const idSet = options.sceneIds && options.sceneIds.length > 0 ? new Set(options.sceneIds) : null;
    const numSet =
      options.sceneNumbers && options.sceneNumbers.length > 0 ? new Set(options.sceneNumbers) : null;

    const selectedScenes = project.scenes
      .filter((scene) => {
        if (idSet && !idSet.has(scene.id)) return false;
        if (numSet && !numSet.has(scene.sceneNumber)) return false;
        if (options.onlyIncomplete && (scene.status === 'COMPLETED' || scene.takeIds.length > 0)) {
          return false;
        }
        return Boolean(scene.prompt && scene.prompt.trim());
      })
      .sort((a, b) => a.sceneNumber - b.sceneNumber);

    if (selectedScenes.length === 0) {
      throw new Error('Không có cảnh nào phù hợp để tạo video trong dự án này.');
    }

    const hasDependencies = selectedScenes.some(
      (s) =>
        typeof s.continuityFromScene === 'number' &&
        selectedScenes.some((other) => other.sceneNumber === s.continuityFromScene)
    );

    const buildRequest = (scene: (typeof selectedScenes)[number]): VeoRequest => ({
      prompt: scene.prompt,
      projectId: project.id,
      sceneId: scene.id,
      sceneNumber: scene.sceneNumber,
      sceneTitle: scene.title,
      aspectRatio: scene.aspectRatio || project.defaultAspectRatio,
      model: options.overrideModel || scene.model || project.defaultModel,
      resolution: options.overrideResolution || scene.resolution || project.defaultResolution,
      durationSeconds: scene.durationSeconds || project.defaultDurationSeconds,
      outputsCount: options.overrideOutputsCount || project.defaultOutputsCount,
      subMode: scene.subMode || project.defaultSubMode,
      visualModeOverride: options.visualModeOverride
    });

    if (!hasDependencies) {
      return await this.submitBatch(selectedScenes.map(buildRequest), {
        concurrency: options.concurrency,
        wait: options.wait
      });
    }

    // Dependency-aware DAG execution: run independent scenes in parallel while holding dependent children until parent finishes
    const startMs = Date.now();
    const batchId = `vbatch_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const activeCount = Math.max(1, this.store.getActiveAccounts('google-flow').length);
    const concurrencyUsed = Math.max(
      1,
      Math.min(options.concurrency || activeCount, activeCount, selectedScenes.length || 1)
    );

    const requests = selectedScenes.map(buildRequest);
    const jobs = requests.map((req) => this.createJobRecord(req, batchId));
    const results: VeoResult[] = new Array(selectedScenes.length);
    const completedBySceneNum = new Map<number, VeoResult>();
    const remaining = new Set<number>(selectedScenes.map((_, i) => i));
    const inFlight = new Set<number>();

    const dagPromise = (async () => {
      while (remaining.size > 0) {
        // Find indices whose parent scene (if inside batch) has completed
        const runnable: number[] = [];
        for (const idx of remaining) {
          if (inFlight.has(idx)) continue;
          const depNum = selectedScenes[idx].continuityFromScene;
          if (typeof depNum === 'number' && selectedScenes.some((s) => s.sceneNumber === depNum)) {
            if (!completedBySceneNum.has(depNum)) continue;
          }
          runnable.push(idx);
        }

        if (runnable.length === 0) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }

        const slice = runnable.slice(0, Math.max(1, concurrencyUsed - inFlight.size));
        if (slice.length === 0) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }

        await Promise.all(
          slice.map(async (idx) => {
            inFlight.add(idx);
            try {
              const res = await this.runJobInternal(jobs[idx], requests[idx]);
              results[idx] = res;
              completedBySceneNum.set(selectedScenes[idx].sceneNumber, res);
            } finally {
              inFlight.delete(idx);
              remaining.delete(idx);
            }
          })
        );
      }
    })();

    if (options.wait) {
      await dagPromise;
      const succeeded = results.filter((r) => r?.success).length;
      return {
        batchId,
        total: selectedScenes.length,
        concurrencyUsed,
        jobs: this.getJobs(200, batchId),
        results,
        succeeded,
        failed: selectedScenes.length - succeeded,
        elapsedMs: Date.now() - startMs
      };
    }

    void dagPromise;
    return {
      batchId,
      total: selectedScenes.length,
      concurrencyUsed,
      jobs
    };
  }

  submitJob(req: VeoRequest, batchId?: string): VideoJobRecord {
    const job = this.createJobRecord(req, batchId);
    void this.runJobInternal(job, req);
    return job;
  }

  async generate(req: VeoRequest, batchId?: string): Promise<VeoResult> {
    const job = this.createJobRecord(req, batchId);
    return await this.runJobInternal(job, req);
  }

  async submitBatch(
    items: VeoRequest[],
    options: { concurrency?: number; wait?: boolean } = {}
  ): Promise<{
    batchId: string;
    total: number;
    concurrencyUsed: number;
    jobs: VideoJobRecord[];
    results?: VeoResult[];
    succeeded?: number;
    failed?: number;
    elapsedMs?: number;
  }> {
    const startMs = Date.now();
    const batchId = `vbatch_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const activeCount = Math.max(1, this.store.getActiveAccounts('google-flow').length);
    const concurrencyUsed = Math.max(
      1,
      Math.min(options.concurrency || activeCount, activeCount, items.length || 1)
    );

    const jobs = items.map((item) => this.createJobRecord(item, batchId));
    let cursor = 0;
    const results: VeoResult[] = new Array(items.length);

    const runLoop = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= items.length) break;
        results[idx] = await this.runJobInternal(jobs[idx], items[idx]);
      }
    };

    const workersPromise = Promise.all(Array.from({ length: concurrencyUsed }, () => runLoop()));

    if (options.wait) {
      await workersPromise;
      const succeeded = results.filter((r) => r?.success).length;
      return {
        batchId,
        total: items.length,
        concurrencyUsed,
        jobs: this.getJobs(200, batchId),
        results,
        succeeded,
        failed: items.length - succeeded,
        elapsedMs: Date.now() - startMs
      };
    }

    void workersPromise;
    return {
      batchId,
      total: items.length,
      concurrencyUsed,
      jobs
    };
  }
}
