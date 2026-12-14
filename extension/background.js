const FLOW_DEFAULT_URL = 'https://flow.google.com/';
const HEARTBEAT_ALARM = 'veo_hub_keepalive';

let config = null; // { accountId, token, hubBaseUrl }
let ws = null;
let heartbeatTimer = null;
let reconnectTimer = null;
let bootstrapTabId = null;

async function loadConfig() {
  if (config) return config;
  const session = await chrome.storage.session.get(['veoHubConfig']);
  if (session?.veoHubConfig) {
    config = session.veoHubConfig;
    return config;
  }
  return null;
}

async function saveConfig(next) {
  config = next;
  await chrome.storage.session.set({ veoHubConfig: next }).catch(() => {});
}

function getWsUrl(cfg) {
  const httpBase = cfg.hubBaseUrl.replace(/\/+$/, '');
  const wsBase = httpBase.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  return `${wsBase}/ws/extension?accountId=${encodeURIComponent(cfg.accountId)}&token=${encodeURIComponent(cfg.token)}`;
}

function sendWs(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function isBootstrapOrBlankUrl(url) {
  if (!url) return true;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('about:') ||
    url.includes('/ext-bootstrap')
  );
}

async function waitForTabReady(tabId, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && tab.status === 'complete' && !isBootstrapOrBlankUrl(tab.url)) {
        await new Promise((r) => setTimeout(r, 700));
        return tab;
      }
    } catch {
      break;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return await chrome.tabs.get(tabId).catch(() => null);
}

async function ensureFlowTab(targetUrl = FLOW_DEFAULT_URL) {
  const tabs = await chrome.tabs.query({});
  let tab =
    tabs.find(
      (t) =>
        t.url &&
        (t.url.includes('flow.google.com') ||
          t.url.includes('labs.google') ||
          t.url.includes('accounts.google.com'))
    ) ||
    (bootstrapTabId ? tabs.find((t) => t.id === bootstrapTabId) : null) ||
    tabs.find((t) => t.active) ||
    tabs[0];

  if (tab && tab.id) {
    if (isBootstrapOrBlankUrl(tab.url)) {
      await new Promise((r) => setTimeout(r, 600));
      tab = await chrome.tabs.get(tab.id).catch(() => tab);
      if (isBootstrapOrBlankUrl(tab?.url)) {
        await chrome.tabs.update(tab.id, { url: targetUrl });
      }
    }
    const readyTab = await waitForTabReady(tab.id, 30000);
    return readyTab || tab;
  }

  const created = await chrome.tabs.create({ url: targetUrl, active: true });
  if (created.id) {
    const readyTab = await waitForTabReady(created.id, 30000);
    return readyTab || created;
  }
  return created;
}

async function injectScriptsFallback(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      files: ['injected.js']
    });
  } catch {
    // Ignore on restricted pages
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['providers/flowSelectors.js', 'content.js']
    });
  } catch {
    // Ignore on restricted pages
  }
}

async function sendToTabWithRetry(tabId, message) {
  await waitForTabReady(tabId, 20000);

  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
      lastErr = err;
      await injectScriptsFallback(tabId);
      await new Promise((r) => setTimeout(r, 450));
    }
  }
  const finalTab = await chrome.tabs.get(tabId).catch(() => null);
  const errMsg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`${errMsg} [tabUrl=${finalTab?.url || 'unknown'}, status=${finalTab?.status || 'unknown'}]`);
}

async function fetchHubAssetAsBase64(item) {
  if (!item || !item.url) return null;
  if (item.base64) return item;
  const res = await fetch(item.url);
  if (!res.ok) {
    throw new Error(`Không tải được ảnh tham chiếu từ Hub (HTTP ${res.status}): ${item.url}`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  let mimeType = res.headers.get('content-type') || item.mimeType || 'image/png';
  let filename = item.filename || 'reference.png';

  // Sniff actual magic bytes (Flow may output WebP saved with .png filename)
  const isPng = buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp =
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50;
  if (isWebp) {
    mimeType = 'image/webp';
    filename = filename.replace(/\.(png|jpe?g|webp)$/i, '.webp');
  } else if (isJpg) {
    mimeType = 'image/jpeg';
    filename = filename.replace(/\.(png|jpe?g|webp)$/i, '.jpg');
  } else if (isPng) {
    mimeType = 'image/png';
    filename = filename.replace(/\.(png|jpe?g|webp)$/i, '.png');
  }

  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return {
    filename,
    mimeType,
    base64: btoa(binary)
  };
}

async function handleRpcCommand(requestId, command, payload) {
  try {
    if (command === 'NAVIGATE') {
      const targetUrl = payload?.url || FLOW_DEFAULT_URL;
      const tab = await ensureFlowTab(targetUrl);
      if (tab.id) {
        await chrome.tabs.update(tab.id, { url: targetUrl });
        await waitForTabReady(tab.id, 30000);
      }
      sendWs({ type: 'RPC_RESULT', requestId, ok: true, data: { url: targetUrl } });
      return;
    }

    if (command === 'FETCH_AND_UPLOAD_VIDEO' || command === 'FETCH_AND_UPLOAD_IMAGE') {
      const { videoUrl, imageUrl, url: rawMediaUrl, uploadUrl } = payload || {};
      const mediaUrl = videoUrl || imageUrl || rawMediaUrl;
      const isImg = command === 'FETCH_AND_UPLOAD_IMAGE';
      if (!mediaUrl || !uploadUrl) {
        throw new Error('Thiếu URL media hoặc uploadUrl.');
      }
      const isValidMediaRes = (r) => {
        if (!r || !r.ok) return false;
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        return !ct.includes('text/html') && !ct.includes('application/json');
      };
      const preferInclude = mediaUrl.includes('flow.google.com') || mediaUrl.includes('labs.google');
      const modes = preferInclude ? ['include', 'omit'] : ['omit', 'include'];
      let res = null;
      for (const cred of modes) {
        const candidate = await fetch(mediaUrl, { credentials: cred }).catch(() => null);
        if (isValidMediaRes(candidate)) {
          res = candidate;
          break;
        }
        if (!res && candidate) res = candidate;
      }
      if (!isValidMediaRes(res)) {
        const statusInfo = res ? `HTTP ${res.status} (${res.headers.get('content-type') || 'unknown'})` : 'network error';
        throw new Error(`Không tải được ${isImg ? 'ảnh' : 'video'} hợp lệ trong trình duyệt (${statusInfo})`);
      }
      const buf = await res.arrayBuffer();
      const ct = res.headers.get('content-type') || (isImg ? 'image/png' : 'video/mp4');
      const uploadRes = await fetch(uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': ct },
        body: buf
      });
      if (!uploadRes.ok) {
        const errTxt = await uploadRes.text().catch(() => '');
        throw new Error(`Upload ${isImg ? 'ảnh' : 'video'} về Hub thất bại (HTTP ${uploadRes.status}): ${errTxt}`);
      }
      const uploadedJson = await uploadRes.json().catch(() => ({ ok: true }));
      sendWs({ type: 'RPC_RESULT', requestId, ok: true, data: uploadedJson });
      return;
    }

    const tab = await ensureFlowTab(FLOW_DEFAULT_URL);
    if (!tab?.id) {
      throw new Error('Không tìm thấy tab Google Flow để thực thi.');
    }

    const tabUrl = tab.url || '';
    if (tabUrl.includes('accounts.google.com')) {
      if (command === 'CHECK_HEALTH') {
        sendWs({
          type: 'RPC_RESULT',
          requestId,
          ok: true,
          data: {
            status: 'NEED_LOGIN',
            email: null,
            credits: null,
            message: 'Chưa đăng nhập Google (redirect sang accounts.google.com).'
          }
        });
        return;
      }
      if (command === 'INSPECT_PAGE') {
        sendWs({
          type: 'RPC_RESULT',
          requestId,
          ok: true,
          data: {
            url: tabUrl,
            title: tab.title || 'Google Sign In',
            isLoginPage: true,
            isFlowPage: false,
            isFlowProject: false
          }
        });
        return;
      }
      if (command === 'RUN_FLOW_T2V' || command === 'RUN_FLOW_T2I') {
        sendWs({
          type: 'RPC_RESULT',
          requestId,
          ok: false,
          error: 'Phiên đăng nhập Google đã hết hạn, cần đăng nhập lại.',
          errorCode: 'NEED_LOGIN'
        });
        return;
      }
    }

    let finalPayload = payload;
    if (command === 'RUN_FLOW_T2V' && payload) {
      const next = { ...payload };
      if (payload.startFrameImage) {
        next.startFrameImage = await fetchHubAssetAsBase64(payload.startFrameImage);
      }
      if (Array.isArray(payload.referenceImages) && payload.referenceImages.length > 0) {
        const loaded = await Promise.all(payload.referenceImages.map((img) => fetchHubAssetAsBase64(img)));
        next.referenceImages = loaded.filter(Boolean);
      }
      finalPayload = next;
    } else if (command === 'RUN_FLOW_T2I' && payload?.baseImage) {
      finalPayload = {
        ...payload,
        baseImage: await fetchHubAssetAsBase64(payload.baseImage)
      };
    }

    const res = await sendToTabWithRetry(tab.id, { command, payload: finalPayload });
    if (res?.ok) {
      sendWs({ type: 'RPC_RESULT', requestId, ok: true, data: res.data });
    } else {
      sendWs({
        type: 'RPC_RESULT',
        requestId,
        ok: false,
        error: res?.error || 'Content script error',
        errorCode: res?.errorCode || 'UNKNOWN'
      });
    }
  } catch (err) {
    sendWs({
      type: 'RPC_RESULT',
      requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      errorCode: 'UNKNOWN'
    });
  }
}

async function connectWebSocket(forceReset = false) {
  const cfg = await loadConfig();
  if (!cfg?.accountId || !cfg?.token || !cfg?.hubBaseUrl) return;

  if (forceReset) {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (ws) {
      const oldWs = ws;
      ws = null;
      try {
        oldWs.close();
      } catch {
        // Ignore
      }
    }
  } else if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    const socket = new WebSocket(getWsUrl(cfg));
    ws = socket;

    socket.onopen = async () => {
      const tabs = await chrome.tabs.query({});
      const flowTab = tabs.find(
        (t) => t.url && (t.url.includes('flow.google.com') || t.url.includes('labs.google'))
      );
      sendWs({
        type: 'HELLO',
        accountId: cfg.accountId,
        token: cfg.token,
        version: '1.0.0',
        url: flowTab?.url || '',
        tabCount: tabs.length
      });

      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(async () => {
        const currentTabs = await chrome.tabs.query({});
        const t = currentTabs.find(
          (x) => x.url && (x.url.includes('flow.google.com') || x.url.includes('labs.google'))
        );
        sendWs({
          type: 'HEARTBEAT',
          accountId: cfg.accountId,
          url: t?.url || '',
          tabCount: currentTabs.length
        });
      }, 20000);
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'RPC_REQUEST') {
          handleRpcCommand(msg.requestId, msg.command, msg.payload);
        }
      } catch {
        // Ignore malformed frame
      }
    };

    socket.onclose = () => {
      if (ws === socket) ws = null;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectWebSocket();
        }, 3000);
      }
    };

    socket.onerror = () => {
      // Trigger close & reconnect
    };
  } catch {
    // Retry on next alarm
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'BOOTSTRAP_CONFIG') {
    (async () => {
      if (sender.tab?.id) {
        bootstrapTabId = sender.tab.id;
        // Close any leftover tabs from previous sessions so each profile runs strictly on 1 lightweight tab
        const allTabs = await chrome.tabs.query({}).catch(() => []);
        const extraIds = allTabs
          .filter((t) => typeof t.id === 'number' && t.id !== sender.tab.id)
          .map((t) => t.id);
        if (extraIds.length > 0) {
          await chrome.tabs.remove(extraIds).catch(() => {});
        }
      }
      const nextCfg = {
        accountId: msg.accountId,
        token: msg.token,
        hubBaseUrl: msg.hubBaseUrl
      };
      await saveConfig(nextCfg);
      await connectWebSocket(true);
      sendResponse({ ok: true });

      if (sender.tab?.id && msg.target) {
        setTimeout(() => {
          chrome.tabs.update(sender.tab.id, { url: msg.target }).catch(() => {});
        }, 350);
      }
    })();
    return true;
  }

  if (msg.type === 'TRUSTED_CLICK_POINT' || msg.type === 'TRUSTED_NUDGE_AND_CLICK') {
    const tabId = sender.tab?.id;
    if (!tabId) {
      sendResponse({ ok: false, error: 'Missing sender tabId' });
      return false;
    }
    (async () => {
      const target = { tabId };
      const clickAt = async (x, y) => {
        const cx = Math.round(Number(x));
        const cy = Math.round(Number(y));
        await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: cx,
          y: cy
        });
        await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: cx,
          y: cy,
          button: 'left',
          buttons: 1,
          clickCount: 1
        });
        await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: cx,
          y: cy,
          button: 'left',
          buttons: 0,
          clickCount: 1
        });
      };

      try {
        await chrome.debugger.attach(target, '1.3');
        if (msg.type === 'TRUSTED_NUDGE_AND_CLICK') {
          if (typeof msg.editorX === 'number' && typeof msg.editorY === 'number') {
            await clickAt(msg.editorX, msg.editorY);
            await new Promise((r) => setTimeout(r, 80));
            await chrome.debugger.sendCommand(target, 'Input.insertText', { text: ' ' });
            await new Promise((r) => setTimeout(r, 150));
          }
          await clickAt(msg.submitX, msg.submitY);
        } else {
          await clickAt(msg.x, msg.y);
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      } finally {
        await chrome.debugger.detach(target).catch(() => {});
      }
    })();
    return true;
  }

  if (msg.type === 'FORWARD_EVENT') {
    loadConfig().then((cfg) => {
      if (!cfg) return;
      sendWs({
        type: 'EVENT',
        accountId: cfg.accountId,
        jobId: msg.jobId,
        event: msg.event,
        payload: msg.payload || {}
      });
    });
    return false;
  }
});

chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === HEARTBEAT_ALARM) {
    connectWebSocket();
  }
});

connectWebSocket();
