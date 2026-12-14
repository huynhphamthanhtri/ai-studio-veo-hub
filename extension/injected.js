(() => {
  if (window.__VEO_HUB_MAIN_PATCHED__) return;
  window.__VEO_HUB_MAIN_PATCHED__ = true;

  const ORIGIN_PATTERNS = [
    'aisandbox-pa.googleapis.com',
    '/fx/api/',
    'labs.google/fx',
    'flow.google.com',
    'batchexecute'
  ];

  function postToIsolated(type, payload) {
    try {
      window.postMessage(
        {
          source: '__VEO_HUB_MAIN__',
          type,
          payload
        },
        '*'
      );
    } catch {
      // Ignore cross-frame issues
    }
  }

  function scanObject(
    obj,
    depth = 0,
    ctx = {
      videoUrls: [],
      imageUrls: [],
      credits: null,
      planTier: null,
      status: null,
      progressPercent: null,
      error: null
    }
  ) {
    if (!obj || depth > 12) return ctx;
    if (typeof obj === 'string') {
      const trimmed = obj.trim();
      if (
        (trimmed.startsWith('https://') || trimmed.startsWith('http://')) &&
        (trimmed.includes('flow-content.google/video/') ||
          trimmed.includes('.mp4') ||
          trimmed.includes('video/mp4') ||
          (trimmed.includes('storage.googleapis.com') &&
            (trimmed.includes('ai-sandbox') || trimmed.includes('video'))))
      ) {
        ctx.videoUrls.push(trimmed);
      } else if (
        (trimmed.startsWith('https://') || trimmed.startsWith('http://')) &&
        (trimmed.includes('flow-content.google/image/') ||
          trimmed.includes('flow.google.com/asb/') ||
          /\.(?:png|jpe?g|webp)(?:\?|$)/i.test(trimmed) ||
          (trimmed.includes('lh3.googleusercontent.com') && trimmed.length > 55))
      ) {
        ctx.imageUrls.push(trimmed);
      }
      return ctx;
    }
    if (Array.isArray(obj)) {
      for (const item of obj) {
        scanObject(item, depth + 1, ctx);
      }
      return ctx;
    }
    if (typeof obj === 'object') {
      for (const [key, val] of Object.entries(obj)) {
        const lowerKey = key.toLowerCase();
        if (
          (lowerKey === 'credits' ||
            lowerKey === 'remainingcredits' ||
            lowerKey === 'usercredits' ||
            lowerKey === 'availablecredits' ||
            lowerKey === 'monthlycredits' ||
            lowerKey === 'creditbalance') &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          ctx.credits = val;
        }
        if (
          (lowerKey === 'tier' ||
            lowerKey === 'plantier' ||
            lowerKey === 'subscriptiontier' ||
            lowerKey === 'userpaygatetier') &&
          typeof val === 'string' &&
          val.trim()
        ) {
          ctx.planTier = val.trim();
        }
        if (
          (lowerKey === 'progress' || lowerKey === 'progresspercent' || lowerKey === 'percentcomplete') &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          ctx.progressPercent = val <= 1 ? Math.round(val * 100) : Math.round(val);
        }
        if (
          (lowerKey === 'fifeurl' ||
            lowerKey === 'videourl' ||
            lowerKey === 'mediaurl' ||
            lowerKey === 'downloadurl' ||
            lowerKey === 'rawbytesurl') &&
          typeof val === 'string' &&
          val.startsWith('http')
        ) {
          if (val.includes('image') || /\.(?:png|jpe?g|webp)(?:\?|$)/i.test(val)) {
            ctx.imageUrls.push(val);
          } else {
            ctx.videoUrls.push(val);
          }
        }
        if ((lowerKey === 'imageurl' || lowerKey === 'thumbnailurl') && typeof val === 'string' && val.startsWith('http')) {
          ctx.imageUrls.push(val);
        }
        if (lowerKey === 'status' && typeof val === 'string') {
          ctx.status = val;
        }
        if (
          (lowerKey === 'error' || lowerKey === 'publicerror' || lowerKey === 'errormessage') &&
          val
        ) {
          ctx.error = typeof val === 'string' ? val : JSON.stringify(val);
        }
        scanObject(val, depth + 1, ctx);
      }
    }
    return ctx;
  }

  function processResponseText(reqUrl, text) {
    if (!text) return;
    try {
      const clean = text.startsWith(")]}'") ? text.slice(text.indexOf('\n') + 1) : text;
      const json = JSON.parse(clean);
      const found = scanObject(json);

      if (typeof found.credits === 'number' || found.planTier) {
        postToIsolated('CREDITS_DETECTED', {
          credits: found.credits,
          planTier: found.planTier,
          url: reqUrl
        });
      }
      if (found.error) {
        postToIsolated('FLOW_API_ERROR', {
          url: reqUrl,
          error: found.error,
          status: found.status
        });
      }
      if (found.videoUrls.length > 0) {
        postToIsolated('VIDEO_CANDIDATES', {
          url: reqUrl,
          status: found.status,
          videoUrls: Array.from(new Set(found.videoUrls))
        });
      } else if (found.imageUrls.length > 0) {
        postToIsolated('IMAGE_CANDIDATES', {
          url: reqUrl,
          status: found.status,
          imageUrls: Array.from(new Set(found.imageUrls))
        });
      } else if (found.status || typeof found.progressPercent === 'number') {
        postToIsolated('GENERATION_STATUS', {
          url: reqUrl,
          status: found.status,
          progressPercent: found.progressPercent
        });
      }
    } catch {
      const mp4Matches = text.match(
        /https:\/\/[^"\\\s]+(?:flow-content\.google\/video\/[^"\\\s]*|\.mp4|storage\.googleapis\.com[^"\\\s]*video[^"\\\s]*)/g
      );
      if (mp4Matches && mp4Matches.length > 0) {
        postToIsolated('VIDEO_CANDIDATES', {
          url: reqUrl,
          status: 'TEXT_SCAN',
          videoUrls: Array.from(new Set(mp4Matches.map((u) => u.replace(/\\u003d/g, '=').replace(/\\u0026/g, '&'))))
        });
      }

      const imgMatches = text.match(
        /https:\/\/[^"\\\s]+(?:flow-content\.google\/image\/[^"\\\s]*|flow\.google\.com\/asb\/[^"\\\s]+)/g
      );
      if (imgMatches && imgMatches.length > 0) {
        postToIsolated('IMAGE_CANDIDATES', {
          url: reqUrl,
          status: 'TEXT_SCAN',
          imageUrls: Array.from(new Set(imgMatches.map((u) => u.replace(/\\u003d/g, '=').replace(/\\u0026/g, '&'))))
        });
      }
    }
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (...args) {
      const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      const response = await origFetch.apply(this, args);

      try {
        const shouldInspect = ORIGIN_PATTERNS.some((p) => reqUrl.includes(p));
        const ct = (response.headers.get('content-type') || '').toLowerCase();
        if (shouldInspect || reqUrl.includes('googleapis.com')) {
          postToIsolated('FETCH_LOG', {
            kind: 'fetch',
            url: reqUrl.slice(0, 180),
            status: response.status,
            ct: ct.slice(0, 40)
          });
        }
        if (!shouldInspect) return response;

        const clone = response.clone();
        if (!response.ok) {
          const errText = await clone.text().catch(() => '');
          postToIsolated('FLOW_HTTP_ERROR', {
            url: reqUrl,
            status: response.status,
            body: errText.slice(0, 1000)
          });
          return response;
        }

        if (ct.includes('json') || ct.includes('text')) {
          const text = await clone.text().catch(() => '');
          processResponseText(reqUrl, text);
        }
      } catch {
        // Never break page fetch
      }

      return response;
    };
  }

  // Wrap XMLHttpRequest non-invasively for Google Flow RPCs/telemetry
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this._veoMethod = String(method || 'GET').toUpperCase();
    this._veoUrl = String(url || '');
    return origXhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      const reqUrl = this._veoUrl || '';
      if (ORIGIN_PATTERNS.some((p) => reqUrl.includes(p)) || reqUrl.includes('googleapis.com')) {
        this.addEventListener('load', () => {
          try {
            const ct = (this.getResponseHeader('content-type') || '').toLowerCase();
            postToIsolated('FETCH_LOG', {
              kind: 'xhr',
              method: this._veoMethod || 'GET',
              url: reqUrl.slice(0, 180),
              status: this.status,
              ct: ct.slice(0, 40)
            });
            if (this.status >= 400) {
              postToIsolated('FLOW_HTTP_ERROR', {
                url: reqUrl,
                status: this.status,
                body: String(this.responseText || '').slice(0, 800)
              });
            } else if (this.status >= 200 && this.status < 300 && typeof this.responseText === 'string') {
              processResponseText(reqUrl, this.responseText);
            }
          } catch {}
        });
        this.addEventListener('error', () => {
          postToIsolated('FETCH_LOG', {
            kind: 'xhr_err',
            method: this._veoMethod || 'GET',
            url: reqUrl.slice(0, 180),
            status: 0,
            ct: ''
          });
        });
      }
    } catch {}
    return origXhrSend.call(this, body);
  };

  // Capture console.error & unhandled errors cleanly
  const origConsoleError = console.error;
  console.error = function (...errArgs) {
    try {
      const msg = errArgs
        .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a)))
        .join(' ')
        .slice(0, 260);
      postToIsolated('PAGE_ERROR', { msg });
    } catch {}
    return origConsoleError.apply(this, errArgs);
  };
  window.addEventListener('error', (ev) => {
    try {
      postToIsolated('PAGE_ERROR', { msg: String(ev.message || ev.error || 'window.error').slice(0, 260) });
    } catch {}
  });
  window.addEventListener('unhandledrejection', (ev) => {
    try {
      postToIsolated('PAGE_ERROR', { msg: String(ev.reason || 'unhandledrejection').slice(0, 260) });
    } catch {}
  });

  // --- File Upload Observation / Queue Bridge (MAIN World) ---
  let probeUploadActive = false;
  let queuedUploadFiles = []; // [{ base64, filename, mimeType }]
  const origCreateElement = document.createElement.bind(document);
  const origInputClick = HTMLInputElement.prototype.click;
  const origShowOpenFilePicker = window.showOpenFilePicker;

  function base64ToUint8Array(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      arr[i] = bin.charCodeAt(i);
    }
    return arr;
  }

  document.createElement = function (tag, opts) {
    const el = origCreateElement(tag, opts);
    if (String(tag).toLowerCase() === 'input' && probeUploadActive) {
      postToIsolated('UPLOAD_PROBE_EVENT', { ev: 'createElement_input', time: Date.now() });
    }
    return el;
  };

  HTMLInputElement.prototype.click = function () {
    if (this.type === 'file') {
      if (queuedUploadFiles.length > 0) {
        try {
          const batch = this.multiple ? queuedUploadFiles.splice(0) : [queuedUploadFiles.shift()];
          const dt = new DataTransfer();
          for (const item of batch) {
            const bytes = base64ToUint8Array(item.base64);
            const file = new File([bytes], item.filename || 'reference.png', {
              type: item.mimeType || 'image/png'
            });
            dt.items.add(file);
          }
          this.files = dt.files;
          this.dispatchEvent(new Event('input', { bubbles: true }));
          this.dispatchEvent(new Event('change', { bubbles: true }));
          postToIsolated('UPLOAD_INJECTED', {
            count: dt.files.length,
            remaining: queuedUploadFiles.length,
            multiple: Boolean(this.multiple)
          });
          return;
        } catch (err) {
          postToIsolated('UPLOAD_INJECT_ERROR', {
            error: err instanceof Error ? err.message : String(err)
          });
        }
      }
      if (probeUploadActive) {
        postToIsolated('UPLOAD_PROBE_EVENT', {
          ev: 'input_click',
          type: this.type,
          accept: this.accept || '',
          multiple: Boolean(this.multiple),
          inDom: document.contains(this),
          id: this.id || '',
          cls: String(this.className || '').slice(0, 80)
        });
        return;
      }
    }
    return origInputClick.call(this);
  };

  if (typeof origShowOpenFilePicker === 'function') {
    window.showOpenFilePicker = function (opts) {
      if (probeUploadActive) {
        postToIsolated('UPLOAD_PROBE_EVENT', { ev: 'showOpenFilePicker', opts });
        return Promise.reject(new DOMException('Probe aborted', 'AbortError'));
      }
      return origShowOpenFilePicker.call(this, opts);
    };
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== '__VEO_HUB_ISOLATED__') return;
    if (event.data.type === 'SET_UPLOAD_PROBE') {
      probeUploadActive = Boolean(event.data.payload);
    } else if (event.data.type === 'QUEUE_FILE_UPLOAD') {
      queuedUploadFiles = Array.isArray(event.data.payload) ? event.data.payload : [];
    } else if (event.data.type === 'CLEAR_FILE_UPLOAD_QUEUE') {
      queuedUploadFiles = [];
    } else if (event.data.type === 'MAIN_CLICK_SUBMIT') {
      const btn = document.querySelector('button[aria-label="Bắt đầu tạo"], button[aria-label*="generate" i]');
      if (btn) btn.click();
    }
  });
})();
