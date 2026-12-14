(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 1. Always handle bootstrap page immediately (even if script runs once)
  if (
    (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') &&
    window.location.pathname === '/ext-bootstrap'
  ) {
    if (window.__VEO_BOOTSTRAP_SENT__) return;
    window.__VEO_BOOTSTRAP_SENT__ = true;

    const params = new URLSearchParams(window.location.search);
    const accountId = params.get('accountId') || '';
    const token = params.get('token') || '';
    const hubBaseUrl = params.get('hubBaseUrl') || window.location.origin;
    const target = params.get('target') || 'https://labs.google/fx/tools/flow';
    const mode = params.get('mode') || 'worker';

    if (accountId && token) {
      const statusEl = document.getElementById('bootstrap-status');
      if (statusEl) {
        statusEl.textContent = `Đang kết nối Extension tới Hub (${accountId})...`;
      }
      chrome.runtime.sendMessage(
        {
          type: 'BOOTSTRAP_CONFIG',
          accountId,
          token,
          hubBaseUrl,
          target,
          mode
        },
        (res) => {
          if (statusEl) {
            statusEl.textContent = res?.ok
              ? 'Đã kết nối Extension! Đang chuyển hướng sang Google Flow...'
              : `Lỗi kết nối Extension: ${res?.error || 'Unknown'}`;
          }
        }
      );
    }
    return;
  }

  // Idempotency guard for programmatic executeScript fallback
  if (window.__VEO_CONTENT_LOADED__) return;
  window.__VEO_CONTENT_LOADED__ = true;

  const recentNetworkState = {
    credits: null,
    planTier: null,
    videoUrls: [],
    imageUrls: [],
    lastUploadInjected: null,
    lastUploadError: null,
    lastError: null,
    lastStatus: null,
    lastProgressPercent: null,
    fetchLog: [],
    pageErrors: []
  };

  let activeCaptureHandler = null;
  let activeJobCancelFn = null;
  const sessionCapturedVideoUrls = new Set();
  const sessionCapturedImageUrls = new Set();

  // 2. Listen to MAIN-world fetch tap messages
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== '__VEO_HUB_MAIN__') return;

    const { type, payload } = data;
    if (type === 'UPLOAD_PROBE_EVENT') {
      recentNetworkState.uploadProbeEvents = recentNetworkState.uploadProbeEvents || [];
      recentNetworkState.uploadProbeEvents.push(payload);
    } else if (type === 'UPLOAD_INJECTED') {
      recentNetworkState.lastUploadInjected = { ...payload, ts: Date.now() };
    } else if (type === 'UPLOAD_INJECT_ERROR') {
      recentNetworkState.lastUploadError = payload?.error || 'Upload inject error';
    } else if (type === 'IMAGE_CANDIDATES' && Array.isArray(payload?.imageUrls)) {
      for (const u of payload.imageUrls) {
        if (!recentNetworkState.imageUrls.includes(u)) {
          recentNetworkState.imageUrls.push(u);
        }
      }
      activeCaptureHandler?.onImageCandidates?.(payload.imageUrls);
    } else if (type === 'CREDITS_DETECTED') {
      if (typeof payload?.credits === 'number') {
        recentNetworkState.credits = payload.credits;
      }
      if (payload?.planTier) {
        recentNetworkState.planTier = payload.planTier;
      }
      chrome.runtime
        .sendMessage({
          type: 'FORWARD_EVENT',
          event: 'CREDITS_DETECTED',
          payload: {
            credits: recentNetworkState.credits,
            planTier: recentNetworkState.planTier
          }
        })
        .catch(() => {});
    } else if (type === 'VIDEO_CANDIDATES' && Array.isArray(payload?.videoUrls)) {
      for (const u of payload.videoUrls) {
        if (!recentNetworkState.videoUrls.includes(u)) {
          recentNetworkState.videoUrls.push(u);
        }
      }
      activeCaptureHandler?.onVideoCandidates(payload.videoUrls);
    } else if (type === 'FLOW_HTTP_ERROR' || type === 'FLOW_API_ERROR') {
      recentNetworkState.lastError = payload;
      activeCaptureHandler?.onFlowError(payload);
    } else if (type === 'FETCH_LOG' && payload?.url) {
      recentNetworkState.fetchLog.push(payload);
      if (recentNetworkState.fetchLog.length > 25) {
        recentNetworkState.fetchLog.shift();
      }
    } else if (type === 'PAGE_ERROR' && payload?.msg) {
      recentNetworkState.pageErrors.push(payload.msg);
      if (recentNetworkState.pageErrors.length > 15) {
        recentNetworkState.pageErrors.shift();
      }
    } else if (type === 'GENERATION_STATUS') {
      recentNetworkState.lastStatus = payload?.status;
      if (typeof payload?.progressPercent === 'number') {
        recentNetworkState.lastProgressPercent = payload.progressPercent;
      }
    }
  });

  // 3. Report Google email / credits to background shortly after page settles
  setTimeout(() => {
    try {
      const helpers = window.__VEO_FLOW_HELPERS__;
      if (!helpers) return;
      const email = helpers.extractGoogleEmailFromDom();
      const credits = recentNetworkState.credits ?? helpers.extractCreditsFromDom();
      if (email) {
        chrome.runtime
          .sendMessage({ type: 'FORWARD_EVENT', event: 'EMAIL_DETECTED', payload: { email } })
          .catch(() => {});
      }
      if (typeof credits === 'number') {
        chrome.runtime
          .sendMessage({ type: 'FORWARD_EVENT', event: 'CREDITS_DETECTED', payload: { credits } })
          .catch(() => {});
      }
    } catch {
      // Ignore
    }
  }, 2200);

  // 4. DOM automation helpers
  function findClickableByHints(hints, root = document) {
    const helpers = window.__VEO_FLOW_HELPERS__;
    const candidates = Array.from(
      root.querySelectorAll('button, [role="button"], a[role="button"], [role="tab"], [role="radio"]')
    ).filter((el) => helpers.isVisible(el));

    for (const hint of hints) {
      const lowerHint = hint.toLowerCase();
      for (const el of candidates) {
        const text = (el.innerText || '').toLowerCase().replace(/\s+/g, ' ').trim();
        const aria = (el.getAttribute('aria-label') || '').toLowerCase().trim();
        const title = (el.getAttribute('title') || '').toLowerCase().trim();
        if (text === lowerHint || aria === lowerHint || title === lowerHint) {
          return el;
        }
      }
    }
    for (const hint of hints) {
      const lowerHint = hint.toLowerCase();
      for (const el of candidates) {
        const combined = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`
          .toLowerCase()
          .replace(/\s+/g, ' ');
        if (combined.includes(lowerHint)) {
          return el;
        }
      }
    }
    return null;
  }

  function findOptionByHints(hints, excludeEls = []) {
    const helpers = window.__VEO_FLOW_HELPERS__;
    const excluded = new Set(excludeEls.filter(Boolean));
    // Google Flow renders settings/aspect/model menus in Angular CDK .cdk-overlay-pane without menu/listbox roles.
    // Search ONLY inside visible overlays when an overlay is open so clicks never leak to left sidebar buttons ("Video").
    const popoverRoots = Array.from(
      document.querySelectorAll(
        '.cdk-overlay-pane, [data-radix-popper-content-wrapper], [role="dialog"], [role="listbox"], [role="menu"]'
      )
    )
      .filter((el) => helpers.isVisible(el) && el.getBoundingClientRect().width > 20)
      .reverse();

    const searchRoots = popoverRoots.length > 0 ? popoverRoots : [document];

    for (const root of searchRoots) {
      const els = Array.from(
        root.querySelectorAll(
          '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="tab"], li, button, [role="button"]'
        )
      ).filter((el) => !excluded.has(el) && helpers.isVisible(el));

      for (const hint of hints) {
        const lower = hint.toLowerCase();
        for (const el of els) {
          const text = (el.innerText || '').toLowerCase().replace(/\s+/g, ' ').trim();
          const aria = (el.getAttribute('aria-label') || '').toLowerCase().trim();
          if (text === lower || aria === lower) return el;
        }
      }
      for (const hint of hints) {
        const lower = hint.toLowerCase();
        for (const el of els) {
          const text = (el.innerText || '').toLowerCase().replace(/\s+/g, ' ').trim();
          const aria = (el.getAttribute('aria-label') || '').toLowerCase().trim();
          if (text.includes(lower) || aria.includes(lower)) return el;
        }
      }
    }
    return null;
  }

  function findPromptInput() {
    const helpers = window.__VEO_FLOW_HELPERS__;
    const textareas = Array.from(document.querySelectorAll('textarea')).filter((el) =>
      helpers.isVisible(el)
    );
    if (textareas.length > 0) {
      textareas.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
      return textareas[0];
    }
    const editables = Array.from(
      document.querySelectorAll('[contenteditable="true"], [role="textbox"]')
    ).filter((el) => helpers.isVisible(el));
    if (editables.length > 0) {
      editables.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
      return editables[0];
    }
    return null;
  }

  async function setInputText(el, text) {
    const cleanText = String(text || '');
    el.focus();
    await sleep(150);

    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) {
        setter.call(el, cleanText);
      } else {
        el.value = cleanText;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    const clearEditable = async () => {
      el.focus();
      const selObj = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selObj?.removeAllRanges();
      selObj?.addRange(range);
      await sleep(50);
      document.execCommand('delete', false);
      await sleep(40);
    };

    const getEditorLen = () => (el.innerText || el.textContent || '').trim().length;
    const minAcceptableLen = Math.min(Math.floor(cleanText.length * 0.6), 80);

    await clearEditable();

    // Slate.js handles pasted multi-line blocks cleanly without prematurely firing Enter
    let pastedAccepted = false;
    if (cleanText.includes('\n') || cleanText.length > 500) {
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', cleanText);
        const pasteEvt = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
        el.dispatchEvent(pasteEvt);
        await sleep(160);
        if (getEditorLen() >= minAcceptableLen) {
          pastedAccepted = true;
        }
      } catch {
        // Fallback below
      }
    }

    if (!pastedAccepted) {
      await clearEditable();
      const inserted = document.execCommand('insertText', false, cleanText);
      await sleep(120);
      if (!inserted || getEditorLen() < minAcceptableLen) {
        const singleLine = cleanText.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
        await clearEditable();
        const insertedSingle = document.execCommand('insertText', false, singleLine);
        await sleep(100);
        if (!insertedSingle || getEditorLen() === 0) {
          el.dispatchEvent(
            new InputEvent('beforeinput', {
              bubbles: true,
              cancelable: true,
              data: cleanText,
              inputType: 'insertText'
            })
          );
          el.textContent = cleanText;
        }
      }
    }

    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: cleanText, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function setDurationSliderSeconds(targetSeconds) {
    const slider = document.querySelector(
      'flow-duration-slider input[type="range"], input.mdc-slider__input[aria-label*="Độ dài" i], input.mdc-slider__input[aria-label*="Duration" i], [role="slider"]'
    );
    if (!slider) return null;

    const readDisplayedSec = () => {
      const valEl = document.querySelector('.duration-slider-value');
      const txt = (valEl?.innerText || '').trim();
      const m = txt.match(/(\d+)/);
      return m ? Number(m[1]) : null;
    };

    const min = Number(slider.min || slider.getAttribute('aria-valuemin') || 0);
    const max = Number(slider.max || slider.getAttribute('aria-valuemax') || 7);
    const currentRaw = Number(slider.value ?? slider.getAttribute('aria-valuenow') ?? 0);
    const currentDisp = readDisplayedSec();

    const offset = currentDisp !== null ? currentDisp - currentRaw : 3;
    const clampedSeconds = Math.max(min + offset, Math.min(max + offset, Math.round(targetSeconds)));
    const targetRaw = Math.max(min, Math.min(max, clampedSeconds - offset));

    // 1. Pointer-click directly on the mat-slider track at the target ratio
    const track =
      slider.closest('mat-slider')?.querySelector('.mdc-slider__track') ||
      slider.closest('mat-slider') ||
      slider;
    const rect = track.getBoundingClientRect();
    if (rect.width > 10 && max > min) {
      const ratio = (targetRaw - min) / (max - min);
      const clientX = Math.round(rect.left + rect.width * ratio);
      const clientY = Math.round(rect.top + rect.height / 2);
      const evtOpts = { bubbles: true, cancelable: true, clientX, clientY, button: 0, view: window };
      track.dispatchEvent(new PointerEvent('pointerdown', evtOpts));
      track.dispatchEvent(new MouseEvent('mousedown', evtOpts));
      track.dispatchEvent(new PointerEvent('pointerup', evtOpts));
      track.dispatchEvent(new MouseEvent('mouseup', evtOpts));
      track.dispatchEvent(new MouseEvent('click', evtOpts));
      await sleep(250);
    }

    // 2. Fallback / fine-tune via native range setter + ArrowLeft/ArrowRight
    if (readDisplayedSec() !== clampedSeconds && slider.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(slider, String(targetRaw));
      else slider.value = String(targetRaw);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(200);
    }

    for (let step = 0; step < 10; step++) {
      const disp = readDisplayedSec();
      if (disp === null || disp === clampedSeconds) break;
      const isRight = disp < clampedSeconds;
      const key = isRight ? 'ArrowRight' : 'ArrowLeft';
      const keyCode = isRight ? 39 : 37;
      slider.focus();
      slider.dispatchEvent(
        new KeyboardEvent('keydown', { key, code: key, keyCode, which: keyCode, bubbles: true })
      );
      await sleep(90);
    }

    return readDisplayedSec();
  }

  function collectVisibleVideoUrls() {
    const urls = [];
    for (const video of document.querySelectorAll('video')) {
      const s = video.currentSrc || video.src || video.querySelector('source')?.src || '';
      if (s && (s.startsWith('https://') || s.startsWith('http://'))) {
        urls.push(s);
      }
    }
    return urls;
  }

  function collectVideoThumbnailImgs() {
    const helpers = window.__VEO_FLOW_HELPERS__;
    return Array.from(document.querySelectorAll('img')).filter((img) => {
      if (!helpers.isVisible(img)) return false;
      const rect = img.getBoundingClientRect();
      if (rect.width < 100) return false;
      const alt = (img.alt || '').toLowerCase();
      const src = (img.currentSrc || img.src || '').toLowerCase();
      return alt.includes('video') || src.includes('/asb/');
    });
  }

  function scrapeVisibleProgressPercent() {
    const els = Array.from(document.querySelectorAll('span, div, p, [role="progressbar"]'));
    for (const el of els) {
      if (!window.__VEO_FLOW_HELPERS__.isVisible(el)) continue;
      const ariaVal = el.getAttribute('aria-valuenow');
      if (ariaVal && /^\d{1,3}$/.test(ariaVal)) {
        const n = Number(ariaVal);
        if (n >= 0 && n <= 100) return n;
      }
      const txt = (el.innerText || '').trim();
      if (txt.length <= 20) {
        const m = txt.match(/^(\d{1,3})%$/);
        if (m) {
          const n = Number(m[1]);
          if (n >= 0 && n <= 100) return n;
        }
      }
    }
    return null;
  }

  function classifyPageBlockingError() {
    const url = window.location.href;
    if (url.includes('accounts.google.com') || url.includes('flow.google.com/about')) {
      return {
        code: 'NEED_LOGIN',
        message: 'Chưa đăng nhập Google Flow (trang yêu cầu Sign In / flow.google.com/about).'
      };
    }
    const sel = window.__VEO_FLOW_SELECTORS__;
    const bodyText = (document.body?.innerText || '').toLowerCase();
    for (const txt of sel.regionBlockedTexts) {
      if (bodyText.includes(txt)) {
        return {
          code: 'REGION_BLOCKED',
          message: 'Google Flow chưa khả dụng ở khu vực/IP hiện tại của tài khoản này.'
        };
      }
    }
    return null;
  }

  function classifyErrorText(raw) {
    const lower = String(raw || '').toLowerCase();
    const sel = window.__VEO_FLOW_SELECTORS__;
    if (sel.policyErrorTexts.some((p) => lower.includes(p))) {
      return { code: 'POLICY_VIOLATION', message: `Google Flow từ chối do chính sách nội dung: ${raw}` };
    }
    if (sel.quotaErrorTexts.some((p) => lower.includes(p)) || lower.includes('insufficient_credits')) {
      return { code: 'QUOTA_EXHAUSTED', message: `Tài khoản đã hết credit/hạn mức Flow: ${raw}` };
    }
    if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('rate limit')) {
      return { code: 'RATE_LIMITED', message: `Tài khoản bị giới hạn tốc độ (429): ${raw}` };
    }
    return { code: 'UNKNOWN', message: String(raw || 'Lỗi không xác định từ Google Flow') };
  }

  async function dismissFlowOnboardingAndAgent() {
    // 1. Dismiss multi-step first-time Google Flow privacy/welcome modal (.onboarding-dialog-panel)
    for (let step = 0; step < 6; step++) {
      const panel = document.querySelector('.onboarding-dialog-panel');
      if (panel && window.__VEO_FLOW_HELPERS__.isVisible(panel)) {
        const scrollDownBtn = Array.from(panel.querySelectorAll('button')).find(
          (b) => window.__VEO_FLOW_HELPERS__.isVisible(b) && (b.innerText || '').toLowerCase().includes('di chuyển xuống cuối')
        );
        if (scrollDownBtn) {
          scrollDownBtn.click();
          await sleep(300);
        }
        const privacyEl = panel.querySelector('.privacy-content');
        if (privacyEl) privacyEl.scrollTop = privacyEl.scrollHeight;
        await sleep(200);
        const stepBtn = Array.from(panel.querySelectorAll('button')).find((b) => {
          if (!window.__VEO_FLOW_HELPERS__.isVisible(b) || b.disabled) return false;
          const t = (b.innerText || '').trim().toLowerCase();
          return ['tiếp tục', 'tiếp theo', 'bắt đầu', 'đồng ý', 'accept', 'agree', 'done', 'xong', 'got it'].some((h) => t.includes(h));
        });
        if (stepBtn) {
          stepBtn.click();
          await sleep(500);
          continue;
        }
      }

      const bodyTxt = (document.body?.innerText || '').toLowerCase();
      const hasWelcome =
        bodyTxt.includes('google flow là một ứng dụng') ||
        bodyTxt.includes('trải nghiệm và cùng phát triển') ||
        (bodyTxt.includes('research') && bodyTxt.includes('marketing'));
      if (!hasWelcome) break;

      const nextBtn = Array.from(document.querySelectorAll('button')).find((b) => {
        if (!window.__VEO_FLOW_HELPERS__.isVisible(b) || b.disabled) return false;
        const t = (b.innerText || '').trim().toLowerCase();
        return (
          t === 'tiếp theo' ||
          t === 'tiếp tục' ||
          t === 'next' ||
          t === 'continue' ||
          t === 'get started' ||
          t === 'bắt đầu' ||
          t === 'xong' ||
          t === 'done'
        );
      });
      if (!nextBtn) break;
      nextBtn.click();
      await sleep(600);
    }

    // 2. Toggle OFF "Tác nhân Flow" (Flow Agent) if active (`text === 'spark'` instead of `'spark_off'`)
    const agentToggle = Array.from(document.querySelectorAll('button')).find((b) => {
      if (!window.__VEO_FLOW_HELPERS__.isVisible(b)) return false;
      const t = (b.innerText || '').trim().toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      return t === 'spark' && (aria.includes('tác nhân flow') || aria.includes('flow agent') || aria === '');
    });
    if (agentToggle) {
      agentToggle.click();
      await sleep(600);
    }

    // 3. Close Flow Agent side panel if still visible
    const closeAgentBtn = Array.from(document.querySelectorAll('button')).find((b) => {
      if (!window.__VEO_FLOW_HELPERS__.isVisible(b)) return false;
      const t = (b.innerText || '').trim().toLowerCase();
      return t === 'right_panel_close';
    });
    if (closeAgentBtn) {
      closeAgentBtn.click();
      await sleep(500);
    }
  }

  async function ensureFlowProjectReady() {
    const sel = window.__VEO_FLOW_SELECTORS__;
    await dismissFlowOnboardingAndAgent();

    // If tab was left inside /edit/... video editor, navigate back to project gallery first
    if (window.location.href.includes('/edit/')) {
      const backBtn = Array.from(document.querySelectorAll('button')).find((b) => {
        const t = (b.innerText || '').trim().toLowerCase();
        const aria = (b.getAttribute('aria-label') || '').toLowerCase();
        return t === 'arrow_back' || aria.includes('quay lại') || aria.includes('back');
      });
      if (backBtn) {
        backBtn.click();
        for (let i = 0; i < 20; i++) {
          await sleep(350);
          if (!window.location.href.includes('/edit/')) {
            await sleep(800);
            break;
          }
        }
      }
    }

    if (window.location.href.includes('/project/') && !window.location.href.includes('/edit/') && findPromptInput()) {
      await dismissFlowOnboardingAndAgent();
      return;
    }

    const existingProjLink = Array.from(document.querySelectorAll('a[href*="/project/"]')).find((el) =>
      window.__VEO_FLOW_HELPERS__.isVisible(el)
    );
    if (existingProjLink) {
      existingProjLink.click();
      for (let i = 0; i < 25; i++) {
        await sleep(400);
        if (window.location.href.includes('/project/') && findPromptInput()) {
          await sleep(700);
          await dismissFlowOnboardingAndAgent();
          return;
        }
      }
    }

    const newProjBtn = findClickableByHints(sel.newProjectTextHints);
    if (newProjBtn) {
      newProjBtn.click();
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if (window.location.href.includes('/project/') || findPromptInput()) {
          await sleep(900);
          await dismissFlowOnboardingAndAgent();
          return;
        }
      }
    }
  }

  async function ensureAllMediaTabSelected() {
    const helpers = window.__VEO_FLOW_HELPERS__;
    const allMediaBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((el) => {
      if (!helpers.isVisible(el)) return false;
      const t = (el.innerText || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const aria = (el.getAttribute('aria-label') || '').toLowerCase().trim();
      return (
        t.includes('tất cả nội dung nghe nhìn') ||
        aria.includes('tất cả nội dung nghe nhìn') ||
        t.includes('all media') ||
        aria.includes('all media')
      );
    });
    if (!allMediaBtn) return;
    const isActive =
      allMediaBtn.getAttribute('aria-pressed') === 'true' ||
      allMediaBtn.getAttribute('aria-selected') === 'true' ||
      Boolean(allMediaBtn.getAttribute('aria-current'));
    if (!isActive) {
      allMediaBtn.click();
      await sleep(450);
    }
  }

  function findSettingsTriggerButton() {
    const helpers = window.__VEO_FLOW_HELPERS__;
    const candidates = Array.from(document.querySelectorAll('button, [role="button"]')).filter((el) =>
      helpers.isVisible(el)
    );

    // 1. Exact aria-label for the Flow generation settings pill ("Điều kiện kích hoạt cài đặt" / "Settings trigger")
    const byAria = candidates.find((el) => {
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      return aria.includes('kích hoạt cài đặt') || aria.includes('settings trigger') || aria.includes('model and settings');
    });
    if (byAria) return byAria;

    // 2. Pill text containing aspect ratio / resolution / output count / duration
    const byPillText = candidates.find((el) => {
      const t = (el.innerText || '').toLowerCase().trim();
      if (t === 'settings_2') return false;
      return (
        t.includes('crop_16_9') ||
        t.includes('crop_9_16') ||
        t.includes('16:9') ||
        t.includes('9:16') ||
        /\b(360p|720p|1080p)\b/.test(t) ||
        /\bx[1-4]\b/.test(t) ||
        t.includes('omni') ||
        t.includes('veo')
      );
    });
    return byPillText || null;
  }

  function findModelDropdownTrigger() {
    const helpers = window.__VEO_FLOW_HELPERS__;
    const settingsBtn = findSettingsTriggerButton();
    const overlays = Array.from(document.querySelectorAll('.cdk-overlay-pane')).filter((el) =>
      helpers.isVisible(el)
    );
    const roots = overlays.length > 0 ? [...overlays.reverse(), document] : [document];
    for (const root of roots) {
      const candidates = Array.from(
        root.querySelectorAll('button, [role="combobox"], [role="button"]')
      ).filter((el) => el !== settingsBtn && helpers.isVisible(el));
      const found = candidates.find((el) => {
        const t = (el.innerText || '').toLowerCase();
        return t.includes('omni') || t.includes('veo') || t.includes('flash') || t.includes('quality');
      });
      if (found) return found;
    }
    return null;
  }

  async function inspectFlowPageDeep(openSettings = false, clickLatestVideo = false, probeVisualModes = false) {
    const baseInfo = window.__VEO_FLOW_HELPERS__.inspectFlowPage();
    if (baseInfo.isLoginPage) {
      return {
        ...baseInfo,
        recentNetworkUrls: recentNetworkState.videoUrls.slice(-10),
        lastNetworkError: recentNetworkState.lastError,
        lastNetworkStatus: recentNetworkState.lastStatus,
        planTier: recentNetworkState.planTier
      };
    }

    if (probeVisualModes) {
      await ensureFlowProjectReady();
      await ensureAllMediaTabSelected();
      await sleep(500);
      const helpers = window.__VEO_FLOW_HELPERS__;
      const sel = window.__VEO_FLOW_SELECTORS__;

      let popoverFullText21 = '';
      let imageModelOptions = [];
      let selected21 = false;
      const trig = findSettingsTriggerButton();
      if (trig) {
        trig.click();
        await sleep(500);
        const imgBtn = findOptionByHints(sel.imageModeHints, [trig]);
        if (imgBtn) {
          imgBtn.click();
          await sleep(450);
        }
        const activePane = Array.from(document.querySelectorAll('.cdk-overlay-pane'))
          .filter((el) => helpers.isVisible(el))
          .pop();

        const imgModelTrig = activePane
          ? Array.from(activePane.querySelectorAll('button, [role="button"]')).find((b) => {
              const t = (b.innerText || '').toLowerCase();
              return helpers.isVisible(b) && (t.includes('nano') || t.includes('imagen') || t.includes('banana'));
            })
          : null;
        if (imgModelTrig) {
          imgModelTrig.click();
          await sleep(400);
          const panes = Array.from(document.querySelectorAll('.cdk-overlay-pane')).filter((el) =>
            helpers.isVisible(el)
          );
          const topPane = panes[panes.length - 1];
          if (topPane) {
            const opts = Array.from(topPane.querySelectorAll('button, [role="option"], [role="menuitem"], li')).filter(
              (el) => helpers.isVisible(el)
            );
            imageModelOptions = opts
              .map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim())
              .filter(Boolean);
            const opt21 = opts.find((el) => {
              const txt = (el.innerText || '').toLowerCase();
              return txt.includes('nano banana 2.1') || txt.includes('2.1');
            });
            if (opt21) {
              opt21.click();
              selected21 = true;
              await sleep(400);
            }
          }
        }

        const activePaneAfter = Array.from(document.querySelectorAll('.cdk-overlay-pane'))
          .filter((el) => helpers.isVisible(el))
          .pop();
        popoverFullText21 = (activePaneAfter?.innerText || '').replace(/\s+/g, ' ').trim();
        await closeActiveOverlays();
        await sleep(300);
      }

      const promptInput = findPromptInput();
      if (promptInput) {
        await setInputText(promptInput, 'A cute stylized red apple on grey studio background, 3D render');
        await sleep(600);
      }

      const submitBtn = promptInput ? findSubmitButton(promptInput) : null;
      const composerParentHtml = submitBtn?.parentElement?.parentElement?.outerHTML?.slice(0, 1200) || null;
      const fetchBefore = recentNetworkState.fetchLog.length;
      const perfBefore = performance.getEntriesByType('resource').length;

      const snapshotAfter = (fromFetch, fromPerf) => ({
        promptLen: promptInput ? (promptInput.innerText || promptInput.value || '').trim().length : -1,
        newFetches: recentNetworkState.fetchLog.slice(fromFetch),
        newPerf: performance
          .getEntriesByType('resource')
          .slice(fromPerf)
          .map((r) => r.name.slice(0, 140)),
        imgCount: document.querySelectorAll('img').length,
        pageErrors: recentNetworkState.pageErrors.slice(-5),
        lastNetError: recentNetworkState.lastError,
        bodyTail: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(-400)
      });

      if (submitBtn) submitBtn.click();
      await sleep(4000);
      const after21Isolated = snapshotAfter(fetchBefore, perfBefore);

      let after21Main = null;
      if (after21Isolated.newFetches.length === 0) {
        const f2 = recentNetworkState.fetchLog.length;
        const p2 = performance.getEntriesByType('resource').length;
        window.postMessage({ source: '__VEO_HUB_ISOLATED__', type: 'MAIN_CLICK_SUBMIT' }, '*');
        await sleep(4000);
        after21Main = snapshotAfter(f2, p2);
      }

      return {
        url: window.location.href,
        selected21,
        popoverFullText21,
        imageModelOptions,
        composerParentHtml,
        after21Isolated,
        after21Main
      };
    }

    if (clickLatestVideo) {
      const thumb = Array.from(document.querySelectorAll('img')).find((img) => {
        const alt = (img.alt || '').toLowerCase();
        return (
          window.__VEO_FLOW_HELPERS__.isVisible(img) &&
          img.getBoundingClientRect().width > 80 &&
          (alt.includes('video') || (img.src || '').includes('/asb/'))
        );
      });
      if (thumb) {
        thumb.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        thumb.click();
        await sleep(1500);
      }
      const after = window.__VEO_FLOW_HELPERS__.inspectFlowPage();
      return {
        ...after,
        clickedThumbSrc: thumb?.src || null,
        recentNetworkUrls: recentNetworkState.videoUrls.slice(-15)
      };
    }

    if (!openSettings) {
      return {
        ...baseInfo,
        recentNetworkUrls: recentNetworkState.videoUrls.slice(-10),
        lastNetworkError: recentNetworkState.lastError,
        lastNetworkStatus: recentNetworkState.lastStatus,
        planTier: recentNetworkState.planTier
      };
    }

    await ensureFlowProjectReady();
    await sleep(600);

    const trigger = findSettingsTriggerButton();
    let settingsSnapshot = null;

    if (trigger) {
      trigger.click();
      await sleep(650);

      const helpers = window.__VEO_FLOW_HELPERS__;
      const popoverButtons = Array.from(
        document.querySelectorAll('button, [role="button"], [role="tab"], [role="radio"], [role="option"]')
      )
        .filter((el) => helpers.isVisible(el))
        .map((el) => (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);

      const sliders = Array.from(
        document.querySelectorAll('input[type="range"], [role="slider"], mat-slider, [aria-valuemin], [class*="slider" i]')
      )
        .slice(0, 20)
        .map((el) => {
          const r = el.getBoundingClientRect();
          const st = window.getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(),
            cls: String(el.className || '').slice(0, 80),
            role: el.getAttribute('role') || '',
            type: el.getAttribute('type') || '',
            min: el.getAttribute('min') || el.getAttribute('aria-valuemin') || '',
            max: el.getAttribute('max') || el.getAttribute('aria-valuemax') || '',
            step: el.getAttribute('step') || '',
            value: el.value ?? el.getAttribute('aria-valuenow') ?? '',
            rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
            opacity: st.opacity,
            display: st.display
          };
        });

      const durationTextNode = Array.from(document.querySelectorAll('span, div, label, p')).find((el) => {
        const t = (el.innerText || '').trim();
        return t.length > 0 && t.length < 40 && (t.includes('Độ dài') || t.toLowerCase().includes('duration'));
      });
      const durationContainerHtml = durationTextNode?.parentElement?.outerHTML?.slice(0, 1200) || null;

      let modelOptions = [];
      const modelTrigger = findModelDropdownTrigger();
      if (modelTrigger) {
        modelTrigger.click();
        await sleep(500);
        modelOptions = Array.from(
          document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], li, [role="listbox"] button')
        )
          .filter((el) => helpers.isVisible(el))
          .map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await sleep(250);
      }

      settingsSnapshot = {
        triggerText: (trigger.innerText || trigger.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(),
        visibleControls: Array.from(new Set(popoverButtons)).slice(0, 60),
        sliders,
        durationContainerHtml,
        modelDropdownTrigger: modelTrigger
          ? (modelTrigger.innerText || '').replace(/\s+/g, ' ').trim()
          : null,
        modelOptions: Array.from(new Set(modelOptions)),
        generationCost: helpers.extractGenerationCostFromDom()
      };

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(250);
    }

    // Also inspect Account Info popover ("Thông tin về tài khoản") to locate credit balance text
    let accountInfoText = null;
    const accInfoBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((el) => {
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      return aria.includes('thông tin về tài khoản') || aria.includes('account info') || aria.includes('credits');
    });
    if (accInfoBtn) {
      accInfoBtn.click();
      await sleep(500);
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]'))
        .filter((el) => window.__VEO_FLOW_HELPERS__.isVisible(el))
        .map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      accountInfoText = dialogs.join(' | ').slice(0, 600) || null;
      const closeAccBtn = Array.from(
        document.querySelectorAll('button, [role="button"]')
      ).find((el) => {
        const aria = (el.getAttribute('aria-label') || '').toLowerCase();
        return (
          window.__VEO_FLOW_HELPERS__.isVisible(el) &&
          (aria.includes('đóng bảng điều khiển tài khoản') || aria.includes('close account'))
        );
      });
      if (closeAccBtn) closeAccBtn.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(220);
    }

    const updatedInfo = window.__VEO_FLOW_HELPERS__.inspectFlowPage();
    return {
      ...updatedInfo,
      settingsSnapshot,
      accountInfoText,
      recentNetworkUrls: recentNetworkState.videoUrls.slice(-10),
      recentFetches: recentNetworkState.fetchLog.slice(-10),
      lastNetworkError: recentNetworkState.lastError,
      lastNetworkStatus: recentNetworkState.lastStatus,
      planTier: recentNetworkState.planTier
    };
  }

  async function extractAccountCreditsViaPopover(forceRefresh = false) {
    if (!forceRefresh) {
      const existing = recentNetworkState.credits ?? window.__VEO_FLOW_HELPERS__.extractCreditsFromDom();
      if (typeof existing === 'number') {
        return { credits: existing, planTier: recentNetworkState.planTier || null };
      }
    }

    if (!window.location.href.includes('/project/')) {
      await ensureFlowProjectReady();
      await sleep(500);
    }

    const accBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((el) => {
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      return (
        window.__VEO_FLOW_HELPERS__.isVisible(el) &&
        (aria.includes('thông tin về tài khoản') || aria.includes('account info'))
      );
    });
    if (!accBtn) return { credits: null, planTier: null };

    accBtn.click();
    await sleep(500);
    const dialogs = Array.from(
      document.querySelectorAll('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]')
    )
      .filter((el) => window.__VEO_FLOW_HELPERS__.isVisible(el))
      .map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim())
      .join(' | ');

    const closeAccBtn = Array.from(
      document.querySelectorAll('button, [role="button"]')
    ).find((el) => {
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      return (
        window.__VEO_FLOW_HELPERS__.isVisible(el) &&
        (aria.includes('đóng bảng điều khiển tài khoản') || aria.includes('close account'))
      );
    });
    if (closeAccBtn) closeAccBtn.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(220);

    let credits = null;
    const m = dialogs.match(/(\d[\d,.]{0,8})\s*(?:tín dụng|credits?)\s*(?:Google\s*Flow)?/i);
    if (m) {
      const n = Number(m[1].replace(/[,.]/g, ''));
      if (Number.isFinite(n)) credits = n;
    }
    let planTier = null;
    if (/\bULTRA\b/i.test(dialogs)) {
      planTier = 'AI Ultra';
    } else if (/\bPRO\b/i.test(dialogs)) {
      planTier = 'AI Pro';
    } else if (/nâng cấp|upgrade/i.test(dialogs)) {
      planTier = /hằng ngày|daily/i.test(dialogs) ? 'Free (Daily Refresh)' : 'Free';
    } else if (dialogs.includes('tín dụng') || dialogs.includes('credits')) {
      planTier = /hằng ngày|daily/i.test(dialogs) ? 'Free (Daily Refresh)' : 'Google AI Member';
    }
    if (typeof credits === 'number') recentNetworkState.credits = credits;
    if (planTier) recentNetworkState.planTier = planTier;
    return { credits, planTier };
  }

  async function configureFlowSettings(options) {
    const {
      aspectRatio = '16:9',
      modelHints = [],
      resolution = '360p',
      durationSeconds,
      outputsCount = 1,
      subMode = 'frames'
    } = options || {};

    const sel = window.__VEO_FLOW_SELECTORS__;
    const settingsBtn = findSettingsTriggerButton();
    if (!settingsBtn) return {};

    settingsBtn.click();
    await sleep(500);

    // 1. Mode = Video (skip the trigger pill itself!)
    const videoBtn = findOptionByHints(sel.videoModeHints, [settingsBtn]);
    if (videoBtn) {
      videoBtn.click();
      await sleep(450);
    }

    // 2. Sub-mode = Khung hình / Frames vs Thành phần / Ingredients
    const subHints = sel.subModeHints[subMode] || sel.subModeHints.frames;
    const subBtn = findOptionByHints(subHints, [settingsBtn]);
    if (subBtn) {
      subBtn.click();
      await sleep(220);
    }

    // 3. Aspect Ratio (16:9 / 9:16)
    const arHints = sel.aspectRatioHints[aspectRatio] || sel.aspectRatioHints['16:9'];
    const arOpt = findOptionByHints(arHints, [settingsBtn]);
    if (arOpt) {
      arOpt.click();
      await sleep(220);
    }

    // 4. Model selection dropdown
    if (Array.isArray(modelHints) && modelHints.length > 0) {
      const modelTrigger = findModelDropdownTrigger();
      if (modelTrigger && modelTrigger !== settingsBtn) {
        const currentModelText = (modelTrigger.innerText || '').toLowerCase();
        const alreadyMatches = modelHints.some((h) => currentModelText.includes(h.toLowerCase()));
        if (!alreadyMatches) {
          modelTrigger.click();
          await sleep(400);
          const modelOpt = findOptionByHints(modelHints, [settingsBtn, modelTrigger]);
          if (modelOpt) {
            modelOpt.click();
            await sleep(300);
          } else {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await sleep(200);
          }
        }
      }
    }

    // 5. Resolution (360p / 720p / 1080p)
    const resHints = sel.resolutionHints[resolution] || [resolution];
    const resOpt = findOptionByHints(resHints, [settingsBtn]);
    if (resOpt) {
      resOpt.click();
      await sleep(220);
    }

    // 6. Duration slider (Độ dài: mat-slider 0..7 => 3..10s)
    let configuredDurationSec = null;
    if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds)) {
      configuredDurationSec = await setDurationSliderSeconds(durationSeconds);
      await sleep(220);
    }

    // 7. Output count (x1 / x2 / x3 / x4)
    const targetCountLabel = `x${Math.max(1, Math.min(4, Number(outputsCount || 1)))}`;
    const countOpt = findOptionByHints([targetCountLabel, String(outputsCount || 1)], [settingsBtn]);
    if (countOpt) {
      countOpt.click();
      await sleep(220);
    }

    const estimatedCost = window.__VEO_FLOW_HELPERS__.extractGenerationCostFromDom();
    await closeActiveOverlays();
    return {
      estimatedCost,
      configuredDurationSec,
      triggerTextAfter: (settingsBtn.innerText || '').replace(/\s+/g, ' ').trim()
    };
  }

  async function closeActiveOverlays() {
    for (let i = 0; i < 4; i++) {
      const agreeBtn = Array.from(document.querySelectorAll('.cdk-overlay-pane button, [role="dialog"] button')).find((b) => {
        if (!window.__VEO_FLOW_HELPERS__.isVisible(b) || b.disabled) return false;
        const t = (b.innerText || '').trim().toLowerCase();
        return t === 'tôi đồng ý' || t === 'i agree';
      });
      if (agreeBtn) {
        agreeBtn.click();
        await sleep(350);
        continue;
      }
      const backdrop = document.querySelector('.cdk-overlay-backdrop');
      if (backdrop) {
        backdrop.click();
        await sleep(220);
        continue;
      }
      const closeBtn = Array.from(document.querySelectorAll('.cdk-overlay-pane button, button')).find((b) => {
        if (!window.__VEO_FLOW_HELPERS__.isVisible(b)) return false;
        const t = (b.innerText || '').trim().toLowerCase();
        const aria = (b.getAttribute('aria-label') || '').trim().toLowerCase();
        return aria === 'đóng' || aria === 'close' || (t === 'close' && aria.includes('thêm thành phần'));
      });
      if (closeBtn) {
        closeBtn.click();
        await sleep(220);
        continue;
      }
      const targetEl = document.activeElement || document.body;
      targetEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      await sleep(220);
      const visibleOverlayWithButtons = Array.from(document.querySelectorAll('.cdk-overlay-pane')).some(
        (p) => window.__VEO_FLOW_HELPERS__.isVisible(p) && p.querySelector('button, [role="button"]')
      );
      if (!visibleOverlayWithButtons && !document.querySelector('.cdk-overlay-backdrop')) break;
    }
  }

  function getPromptBarContainer() {
    const editor = findPromptInput();
    if (!editor) return document.body;
    let cur = editor.parentElement;
    for (let i = 0; i < 8 && cur && cur !== document.body && cur !== document.documentElement; i++) {
      const hasComposerBtn = Boolean(
        cur.querySelector(
          'button[aria-label*="Bắt đầu tạo" i], button[aria-label*="kích hoạt cài đặt" i], button[aria-label*="Thêm thành phần" i]'
        )
      );
      if (hasComposerBtn) return cur;
      cur = cur.parentElement;
    }
    return editor.closest('form') || editor.parentElement?.parentElement || document.body;
  }

  function getPromptAttachedImagesCount() {
    const helpers = window.__VEO_FLOW_HELPERS__;
    const container = getPromptBarContainer();
    const imgs = Array.from(container.querySelectorAll('img')).filter((img) => {
      if (!helpers.isVisible(img)) return false;
      const src = img.currentSrc || img.src || '';
      if (!src || src.includes('gstatic.com') || src.includes('ogw/')) return false;
      const r = img.getBoundingClientRect();
      return r.width >= 20 && r.height >= 20;
    });
    return imgs.length;
  }

  async function clearExistingAttachments() {
    const helpers = window.__VEO_FLOW_HELPERS__;
    for (let round = 0; round < 6; round++) {
      const container = getPromptBarContainer();
      // Remove any attachment chips (images with close/delete/remove buttons inside prompt area)
      const removeBtn = Array.from(container.querySelectorAll('button, [role="button"]')).find((b) => {
        if (!helpers.isVisible(b)) return false;
        const txt = (b.innerText || '').trim().toLowerCase();
        const aria = (b.getAttribute('aria-label') || '').trim().toLowerCase();
        if (aria.includes('thêm thành phần') || aria.includes('tác nhân flow') || aria.includes('điều kiện kích hoạt')) {
          return false;
        }
        const nearImg = Boolean(b.parentElement?.querySelector('img') || b.closest('[class*="thumb" i], [class*="chip" i], [class*="frame" i], [class*="ingredient" i]')?.querySelector('img'));
        if (nearImg && (txt === 'close' || txt === 'clear' || txt === 'delete' || aria.includes('xóa') || aria.includes('remove') || aria.includes('clear'))) {
          return true;
        }
        return aria.includes('xóa hình ảnh') || aria.includes('remove image') || aria.includes('xóa khung hình') || aria.includes('remove frame') || aria.includes('xóa thành phần') || aria.includes('remove ingredient');
      });
      if (!removeBtn) break;
      removeBtn.click();
      await sleep(250);
    }
  }

  async function attachImagesToFlow(items, mode = 'ingredients') {
    if (!Array.isArray(items) || items.length === 0) return { attached: 0 };
    const helpers = window.__VEO_FLOW_HELPERS__;
    const validItems = items.filter((it) => it && it.base64);
    if (validItems.length === 0) return { attached: 0 };

    const sel = window.__VEO_FLOW_SELECTORS__;
    const beforeAttachedCount = getPromptAttachedImagesCount();

    const uploadSingleBatch = async (batch, isStartFrame) => {
      recentNetworkState.lastUploadInjected = null;
      recentNetworkState.lastUploadError = null;
      window.postMessage({ source: '__VEO_HUB_ISOLATED__', type: 'QUEUE_FILE_UPLOAD', payload: batch }, '*');
      await sleep(80);

      if (isStartFrame) {
        const startBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((el) => {
          if (!helpers.isVisible(el)) return false;
          const t = (el.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
          return sel.startFrameHints.some((h) => t === h || t.includes(h));
        });
        if (!startBtn) {
          throw Object.assign(new Error('Không tìm thấy nút "Bắt đầu" (Start Frame) trên Google Flow.'), {
            errorCode: 'UI_SELECTOR_MISMATCH'
          });
        }
        startBtn.click();
      } else {
        const addIngBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((el) => {
          if (!helpers.isVisible(el)) return false;
          const aria = (el.getAttribute('aria-label') || '').toLowerCase();
          return aria.includes('thêm thành phần vào ô nhập câu lệnh') || aria.includes('add ingredient');
        });
        if (!addIngBtn) {
          throw Object.assign(new Error('Không tìm thấy nút thêm Thành phần trên Google Flow.'), {
            errorCode: 'UI_SELECTOR_MISMATCH'
          });
        }
        addIngBtn.click();
      }

      await sleep(400);

      const overlayImgsBefore = Array.from(document.querySelectorAll('.cdk-overlay-pane img'))
        .map((i) => i.currentSrc || i.src || '')
        .filter(Boolean);

      const findOverlayUploadBtn = () => {
        const panes = Array.from(document.querySelectorAll('.cdk-overlay-pane'))
          .filter((el) => helpers.isVisible(el))
          .reverse();
        for (const root of [...panes, document]) {
          const btns = Array.from(root.querySelectorAll('button, [role="button"], [role="menuitem"]')).filter(
            (b) => helpers.isVisible(b) && !b.disabled
          );
          for (const hint of sel.uploadMediaHints) {
            const match = btns.find((b) => (b.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase().includes(hint));
            if (match) return match;
          }
        }
        return null;
      };

      let uploadBtn = null;
      for (let t = 0; t < 12; t++) {
        uploadBtn = findOverlayUploadBtn();
        if (uploadBtn) break;
        await sleep(250);
      }
      if (!uploadBtn) {
        await closeActiveOverlays();
        throw Object.assign(new Error('Không tìm thấy nút "Tải nội dung nghe nhìn lên" trong menu Flow.'), {
          errorCode: 'UI_SELECTOR_MISMATCH'
        });
      }

      uploadBtn.click();

      // Wait for MAIN world inject confirmation (retry with trusted debugger click if needed)
      let injected = false;
      let triedTrustedUploadClick = false;
      for (let w = 0; w < 25; w++) {
        await sleep(160);
        if (recentNetworkState.lastUploadError) {
          throw new Error(`Lỗi gán file upload: ${recentNetworkState.lastUploadError}`);
        }
        if (recentNetworkState.lastUploadInjected) {
          injected = true;
          break;
        }
        if (w === 6 && !triedTrustedUploadClick) {
          triedTrustedUploadClick = true;
          const r = uploadBtn.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            await chrome.runtime
              .sendMessage({
                type: 'TRUSTED_CLICK_POINT',
                x: Math.round(r.left + r.width / 2),
                y: Math.round(r.top + r.height / 2)
              })
              .catch(() => {});
          }
        }
      }
      if (!injected) {
        throw new Error('Google Flow không kích hoạt input[type="file"] khi bấm Tải nội dung nghe nhìn lên.');
      }

      // Wait for Flow to upload & either auto-attach thumbnail or reveal uploaded media item in overlay
      const expectedTotal = getPromptAttachedImagesCount() + batch.length;
      const clickedOverlaySrcs = new Set();
      for (let w = 0; w < 45; w++) {
        await sleep(500);
        // Google Flow shows a one-time media upload consent dialog ("Tôi đồng ý") on first file upload
        const consentAgreeBtn = Array.from(
          document.querySelectorAll('.cdk-overlay-pane button, [role="dialog"] button')
        ).find((b) => {
          if (!helpers.isVisible(b) || b.disabled) return false;
          const t = (b.innerText || '').trim().toLowerCase();
          return t === 'tôi đồng ý' || t === 'i agree' || t === 'đồng ý' || t === 'agree';
        });
        if (consentAgreeBtn) {
          consentAgreeBtn.click();
          await sleep(600);
          continue;
        }
        const curCount = getPromptAttachedImagesCount();
        if (curCount >= expectedTotal) {
          await closeActiveOverlays();
          return;
        }
        if (w >= 6 && clickedOverlaySrcs.size < batch.length) {
          // If popover remained open and uploaded gallery tile(s) appeared, click newly appearing items
          const overlayImgsNow = Array.from(document.querySelectorAll('.cdk-overlay-pane img')).filter((img) => {
            if (!helpers.isVisible(img)) return false;
            const s = img.currentSrc || img.src || '';
            return Boolean(s && !overlayImgsBefore.includes(s) && !clickedOverlaySrcs.has(s));
          });
          for (const newImg of overlayImgsNow.slice(0, batch.length - clickedOverlaySrcs.size)) {
            const s = newImg.currentSrc || newImg.src || '';
            if (s) clickedOverlaySrcs.add(s);
            const target = newImg.closest('button, [role="button"]') || newImg;
            target.click();
            await sleep(450);
          }
        }
      }

      await closeActiveOverlays();
    };

    try {
      if (mode === 'start_frame') {
        await uploadSingleBatch([validItems[0]], true);
      } else {
        await uploadSingleBatch(validItems.slice(0, 3), false);
      }
    } finally {
      window.postMessage({ source: '__VEO_HUB_ISOLATED__', type: 'CLEAR_FILE_UPLOAD_QUEUE' }, '*');
    }

    await sleep(450);
    const afterCount = getPromptAttachedImagesCount();
    return {
      attached: Math.max(0, afterCount - beforeAttachedCount),
      totalAttached: afterCount,
      beforeAttached: beforeAttachedCount
    };
  }

  async function configureFlowImageSettings(options) {
    const { aspectRatio = '1:1', outputsCount = 1 } = options || {};
    const targetRatio = aspectRatio || '1:1';
    const helpers = window.__VEO_FLOW_HELPERS__;
    const sel = window.__VEO_FLOW_SELECTORS__;
    const settingsBtn = findSettingsTriggerButton();
    if (!settingsBtn) return {};

    settingsBtn.click();
    await sleep(500);

    const imgBtn = findOptionByHints(sel.imageModeHints, [settingsBtn]);
    if (imgBtn) {
      imgBtn.click();
      await sleep(450);
    }

    // Select aspect ratio inside dropdown ("Tỷ lệ khung hình: 9:16" / "16:9" / "1:1") inside overlay
    const overlayRoot =
      Array.from(document.querySelectorAll('.cdk-overlay-pane'))
        .filter((el) => helpers.isVisible(el))
        .pop() || document;
    const arTrig = Array.from(overlayRoot.querySelectorAll('button, [role="button"]')).find((el) => {
      if (!helpers.isVisible(el) || el === settingsBtn) return false;
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      const txt = (el.innerText || '').toLowerCase();
      return (
        aria.includes('tỷ lệ khung hình') ||
        aria.includes('aspect ratio') ||
        (txt.includes('arrow_drop_down') && /\b(1:1|9:16|16:9|4:3|3:4)\b/.test(txt))
      );
    });
    if (arTrig) {
      const curTxt = (arTrig.innerText || '').trim();
      if (!curTxt.includes(targetRatio)) {
        arTrig.click();
        await sleep(350);
        const arChoice = findOptionByHints([targetRatio], [settingsBtn, arTrig]);
        if (arChoice) {
          arChoice.click();
          await sleep(300);
        }
      }
    }

    // Prefer 1K to keep asset generation fast and crisp
    const res1k = findOptionByHints(['1k'], [settingsBtn]);
    if (res1k) {
      res1k.click();
      await sleep(200);
    }

    const cntOpt = findOptionByHints([`x${Math.max(1, Math.min(4, Number(outputsCount || 1)))}`], [settingsBtn]);
    if (cntOpt) {
      cntOpt.click();
      await sleep(200);
    }

    const estimatedCost = helpers.extractGenerationCostFromDom();
    await closeActiveOverlays();
    return { estimatedCost };
  }

  function findSubmitButton(promptEl) {
    const helpers = window.__VEO_FLOW_HELPERS__;
    const container = getPromptBarContainer() || promptEl?.closest('form') || document;
    const btns = Array.from(container.querySelectorAll('button, [role="button"]')).filter((b) =>
      helpers.isVisible(b)
    );
    const isExcluded = (b) => {
      const txt = (b.innerText || '').trim().toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').trim().toLowerCase();
      return (
        txt === 'spark' ||
        txt === 'spark_off' ||
        aria.includes('tác nhân flow') ||
        aria.includes('flow agent') ||
        aria.includes('kích hoạt cài đặt') ||
        aria.includes('thêm thành phần') ||
        aria.includes('tạo bộ sưu tập') ||
        aria.includes('tạo công cụ')
      );
    };
    const isSubmit = (b) => {
      if (isExcluded(b)) return false;
      const txt = (b.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').trim().toLowerCase();
      return (
        aria === 'bắt đầu tạo' ||
        aria.includes('bắt đầu tạo') ||
        aria.includes('start creating') ||
        aria === 'generate' ||
        aria === 'create' ||
        aria === 'submit' ||
        txt === 'arrow_forward' ||
        txt === 'bắt đầu tạo'
      );
    };
    return btns.find(isSubmit) || Array.from(document.querySelectorAll('button')).find((b) => helpers.isVisible(b) && isSubmit(b)) || null;
  }

  async function waitForSubmitButtonEnabled(promptEl, maxWaitMs = 3500) {
    const start = Date.now();
    let nudged = false;
    while (Date.now() - start < maxWaitMs) {
      const btn = findSubmitButton(promptEl);
      const enabled = Boolean(btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
      if (enabled) return { btn, enabled: true };
      if (!nudged && Date.now() - start >= 950 && promptEl) {
        nudged = true;
        promptEl.focus();
        promptEl.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ' ' }));
      }
      await sleep(150);
    }
    const btn = findSubmitButton(promptEl);
    const enabled = Boolean(btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
    return { btn, enabled };
  }

  async function submitFlowPrompt(promptInput, submitBtn) {
    const perfCountBefore = performance.getEntriesByType('resource').length;
    const diag = {
      topTag: null,
      topCls: null,
      backdrops: 0,
      panes: 0,
      trustedClick: null,
      trustedNudge: null,
      perfCountBefore,
      submitHtml: submitBtn?.outerHTML?.slice(0, 260) || null,
      promptHtml: promptInput?.outerHTML?.slice(0, 200) || null
    };
    await closeActiveOverlays();
    await sleep(150);

    const getLen = () => (promptInput?.innerText || promptInput?.value || '').trim().length;

    if (submitBtn) {
      try {
        submitBtn.scrollIntoView({ block: 'center', inline: 'center' });
      } catch {}
      await sleep(100);
      const rect = submitBtn.getBoundingClientRect();
      const cx = Math.round(rect.left + rect.width / 2);
      const cy = Math.round(rect.top + rect.height / 2);
      const topEl = rect.width > 0 && rect.height > 0 ? document.elementFromPoint(cx, cy) : null;
      diag.topTag = topEl?.tagName || null;
      diag.topCls = String(topEl?.className || '').slice(0, 60);
      diag.backdrops = document.querySelectorAll('.cdk-overlay-backdrop').length;
      diag.panes = Array.from(document.querySelectorAll('.cdk-overlay-pane')).filter((p) =>
        window.__VEO_FLOW_HELPERS__.isVisible(p)
      ).length;

      const res = await chrome.runtime
        .sendMessage({ type: 'TRUSTED_CLICK_POINT', x: cx, y: cy })
        .catch((e) => ({ ok: false, error: String(e) }));
      diag.trustedClick = res;
      if (!res?.ok) {
        submitBtn.click();
      }

      await sleep(1400);
      if (getLen() > 0 && promptInput) {
        const eRect = promptInput.getBoundingClientRect();
        const ex = Math.round(eRect.left + Math.min(80, Math.max(10, eRect.width / 2)));
        const ey = Math.round(eRect.top + Math.max(10, eRect.height / 2));
        const nudgeRes = await chrome.runtime
          .sendMessage({
            type: 'TRUSTED_NUDGE_AND_CLICK',
            editorX: ex,
            editorY: ey,
            submitX: cx,
            submitY: cy
          })
          .catch((e) => ({ ok: false, error: String(e) }));
        diag.trustedNudge = nudgeRes;
      }
    }

    return diag;
  }

  function emitProgress(jobId, phase, progressPercent, message, extra = {}) {
    chrome.runtime
      .sendMessage({
        type: 'FORWARD_EVENT',
        event: 'PROGRESS',
        jobId,
        payload: { phase, progressPercent, message, ...extra }
      })
      .catch(() => {});
  }

  async function handleRunFlowT2V(payload) {
    const {
      jobId,
      prompt,
      aspectRatio = '16:9',
      modelHints = [],
      resolution = '360p',
      durationSeconds,
      outputsCount = 1,
      subMode = 'frames',
      timeoutMs = 240000
    } = payload || {};

    const blocking = classifyPageBlockingError();
    if (blocking) {
      throw Object.assign(new Error(blocking.message), { errorCode: blocking.code });
    }

    emitProgress(jobId, 'OPENING_PROJECT', 10, 'Đang mở dự án Google Flow...');
    await ensureFlowProjectReady();
    await ensureAllMediaTabSelected();

    const hasStartFrame = Boolean(payload?.startFrameImage?.base64);
    const refImgs = Array.isArray(payload?.referenceImages)
      ? payload.referenceImages.filter((r) => r && r.base64).slice(0, 3)
      : [];
    const effectiveSubMode = hasStartFrame ? 'frames' : refImgs.length > 0 ? 'ingredients' : subMode;

    emitProgress(jobId, 'CONFIGURING_OPTIONS', 20, 'Đang cấu hình Video / Tỉ lệ / Model / Độ phân giải...');
    const cfgInfo = await configureFlowSettings({
      aspectRatio,
      modelHints,
      resolution,
      durationSeconds,
      outputsCount,
      subMode: effectiveSubMode
    });

    await sleep(450);
    await clearExistingAttachments();

    if (hasStartFrame) {
      emitProgress(jobId, 'ATTACHING_MEDIA', 26, 'Đang đính kèm Khung hình đầu (Start Frame)...');
      await attachImagesToFlow([payload.startFrameImage], 'start_frame');
    } else if (refImgs.length > 0) {
      emitProgress(jobId, 'ATTACHING_MEDIA', 26, `Đang đính kèm ${refImgs.length} ảnh Thành phần tham chiếu...`);
      await attachImagesToFlow(refImgs, 'ingredients');
    }

    await sleep(400);

    const promptInput = findPromptInput();
    if (!promptInput) {
      throw Object.assign(
        new Error('Không tìm thấy ô nhập prompt trên Google Flow (UI có thể đã thay đổi). Hãy bấm Inspect để kiểm tra.'),
        { errorCode: 'UI_SELECTOR_MISMATCH' }
      );
    }

    const existingDomVideos = new Set(collectVisibleVideoUrls());
    const existingThumbSrcs = new Set(
      collectVideoThumbnailImgs().map((img) => img.currentSrc || img.src || '')
    );
    const existingNetVideos = new Set(recentNetworkState.videoUrls);
    const targetCount = Math.max(1, Math.min(4, Number(outputsCount || 1)));

    emitProgress(jobId, 'SUBMITTING_PROMPT', 32, 'Đang nhập prompt và gửi lệnh tạo video...');
    await setInputText(promptInput, prompt);
    await sleep(450);

    const { btn: submitBtn, enabled: submitEnabled } = await waitForSubmitButtonEnabled(promptInput, 3500);

    const resultPromise = new Promise((resolve, reject) => {
      let settled = false;
      let inspectingThumb = false;
      const startedAt = Date.now();
      const capturedUrls = new Set();
      const processedThumbSrcs = new Set();
      const thumbRetryMap = new Map();

      const maybeFinish = async (source) => {
        if (settled) return;
        if (capturedUrls.size >= targetCount) {
          settled = true;
          cleanup();
          const list = Array.from(capturedUrls);
          emitProgress(jobId, 'VIDEO_CAPTURED', 92, `Đã nhận ${list.length} video MP4, chuẩn bị tải về...`);
          const freshQuota = await extractAccountCreditsViaPopover(true).catch(() => ({ credits: null }));
          resolve({
            videoUrl: list[0],
            videoUrls: list,
            source,
            estimatedCost: cfgInfo?.estimatedCost ?? null,
            configuredDurationSec: cfgInfo?.configuredDurationSec ?? null,
            detectedCredits:
              freshQuota?.credits ??
              recentNetworkState.credits ??
              window.__VEO_FLOW_HELPERS__.extractCreditsFromDom(),
            pageUrl: window.location.href
          });
        }
      };

      const finishErr = (message, code) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(Object.assign(new Error(message), { errorCode: code }));
      };

      activeJobCancelFn = (cancelJobId) => {
        if (!cancelJobId || cancelJobId === jobId) {
          finishErr('Job đã bị hủy bởi người dùng.', 'CANCELLED');
        }
      };

      const pollTimer = setInterval(async () => {
        if (settled || inspectingThumb) return;
        const elapsedMs = Date.now() - startedAt;

        if (elapsedMs > 6000) {
          for (const u of collectVisibleVideoUrls()) {
            if (!existingDomVideos.has(u) && !sessionCapturedVideoUrls.has(u)) {
              capturedUrls.add(u);
              sessionCapturedVideoUrls.add(u);
            }
          }
          if (capturedUrls.size >= targetCount) {
            await maybeFinish('dom');
            return;
          }

          for (const u of recentNetworkState.videoUrls) {
            if (!existingNetVideos.has(u) && !sessionCapturedVideoUrls.has(u)) {
              capturedUrls.add(u);
              sessionCapturedVideoUrls.add(u);
            }
          }
          if (capturedUrls.size >= targetCount) {
            await maybeFinish('network');
            return;
          }

          const nowMs = Date.now();
          const newThumbs = collectVideoThumbnailImgs().filter((img) => {
            const src = img.currentSrc || img.src || '';
            if (!src || existingThumbSrcs.has(src) || processedThumbSrcs.has(src)) return false;
            const retry = thumbRetryMap.get(src);
            if (!retry) return true;
            return retry.attempts < 4 && nowMs - retry.lastAttemptAt > 8000;
          });

          if (newThumbs.length > 0) {
            inspectingThumb = true;
            try {
              const thumb = newThumbs[0];
              const thumbSrc = thumb.currentSrc || thumb.src || '';
              const prevRetry = thumbRetryMap.get(thumbSrc) || { attempts: 0, lastAttemptAt: 0 };
              thumbRetryMap.set(thumbSrc, { attempts: prevRetry.attempts + 1, lastAttemptAt: Date.now() });

              const clickable = thumb.closest('a, button, [role="button"]') || thumb;
              clickable.click();
              await sleep(1200);

              if (!window.location.href.includes('/edit/')) {
                const expandedThumbs = collectVideoThumbnailImgs().filter((img) => {
                  const s = img.currentSrc || img.src || '';
                  return s && !existingThumbSrcs.has(s) && !processedThumbSrcs.has(s);
                });
                const candidateThumbs =
                  expandedThumbs.length > 0 ? expandedThumbs : collectVideoThumbnailImgs();
                for (const subThumb of candidateThumbs.slice(0, targetCount)) {
                  const subClick = subThumb.closest('a, button, [role="button"]') || subThumb;
                  subClick.click();
                  for (let w = 0; w < 50; w++) {
                    await sleep(400);
                    const vids = collectVisibleVideoUrls().filter(
                      (u) => !existingDomVideos.has(u) && !sessionCapturedVideoUrls.has(u)
                    );
                    if (vids.length > 0) {
                      for (const v of vids) {
                        capturedUrls.add(v);
                        sessionCapturedVideoUrls.add(v);
                      }
                      break;
                    }
                  }
                  if (window.location.href.includes('/edit/')) {
                    const backBtn = Array.from(document.querySelectorAll('button')).find((b) => {
                      const t = (b.innerText || '').trim().toLowerCase();
                      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
                      return t === 'arrow_back' || aria.includes('quay lại') || aria.includes('back');
                    });
                    if (backBtn) {
                      backBtn.click();
                      await sleep(700);
                    }
                  }
                  if (capturedUrls.size >= targetCount) break;
                }
                if (capturedUrls.size > 0) {
                  processedThumbSrcs.add(thumbSrc);
                }
              } else {
                let foundAnyForThumb = false;
                for (let w = 0; w < 50; w++) {
                  await sleep(400);
                  const vids = collectVisibleVideoUrls().filter(
                    (u) => !existingDomVideos.has(u) && !sessionCapturedVideoUrls.has(u)
                  );
                  if (vids.length > 0) {
                    for (const v of vids) {
                      capturedUrls.add(v);
                      sessionCapturedVideoUrls.add(v);
                    }
                    foundAnyForThumb = true;
                    break;
                  }
                }
                if (foundAnyForThumb) {
                  processedThumbSrcs.add(thumbSrc);
                }
                if (window.location.href.includes('/edit/')) {
                  const backBtn = Array.from(document.querySelectorAll('button')).find((b) => {
                    const t = (b.innerText || '').trim().toLowerCase();
                    const aria = (b.getAttribute('aria-label') || '').toLowerCase();
                    return t === 'arrow_back' || aria.includes('quay lại') || aria.includes('back');
                  });
                  if (backBtn) {
                    backBtn.click();
                    await sleep(700);
                  }
                }
              }

              if (capturedUrls.size >= targetCount) {
                await maybeFinish('thumbnail_click');
                return;
              }
            } finally {
              inspectingThumb = false;
            }
          }
        }

        const bodyTail = (document.body?.innerText || '').slice(-1500).toLowerCase();
        const sel = window.__VEO_FLOW_SELECTORS__;
        const matchedPolicy = sel.policyErrorTexts.find((p) => bodyTail.includes(p));
        if (matchedPolicy) {
          const idx = bodyTail.indexOf(matchedPolicy);
          const snippet = bodyTail.slice(Math.max(0, idx - 60), idx + 120).replace(/\s+/g, ' ');
          finishErr(`Google Flow từ chối prompt do chính sách nội dung (${matchedPolicy}: "${snippet}").`, 'POLICY_VIOLATION');
          return;
        }
        if (sel.quotaErrorTexts.some((p) => bodyTail.includes(p))) {
          finishErr('Tài khoản đã hết tín dụng Google Flow.', 'QUOTA_EXHAUSTED');
          return;
        }

        const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
        const livePct = scrapeVisibleProgressPercent() ?? recentNetworkState.lastProgressPercent;
        const smoothPct =
          typeof livePct === 'number'
            ? Math.max(35, Math.min(90, livePct))
            : Math.min(89, 35 + Math.round((elapsedSec / 120) * 54));

        emitProgress(
          jobId,
          'GENERATING',
          smoothPct,
          `Đang render trên Google Flow (${smoothPct}% • ${elapsedSec}s)...`,
          { elapsedSec }
        );
      }, 2500);

      const overallTimer = setTimeout(() => {
        if (capturedUrls.size > 0) {
          settled = true;
          cleanup();
          const list = Array.from(capturedUrls);
          resolve({
            videoUrl: list[0],
            videoUrls: list,
            source: 'partial',
            estimatedCost: cfgInfo?.estimatedCost ?? null,
            detectedCredits:
              recentNetworkState.credits ?? window.__VEO_FLOW_HELPERS__.extractCreditsFromDom(),
            pageUrl: window.location.href
          });
          return;
        }
        finishErr(`Timeout ${Math.round(timeoutMs / 1000)}s chờ Google Flow xuất video.`, 'TIMEOUT');
      }, timeoutMs);

      activeCaptureHandler = {
        onVideoCandidates: (urls) => {
          for (const u of urls) {
            if (!existingNetVideos.has(u) && !sessionCapturedVideoUrls.has(u)) {
              capturedUrls.add(u);
              sessionCapturedVideoUrls.add(u);
            }
          }
          void maybeFinish('network');
        },
        onFlowError: (errPayload) => {
          const raw = errPayload?.error || errPayload?.body || `HTTP ${errPayload?.status || ''}`;
          const classified = classifyErrorText(raw);
          finishErr(classified.message, classified.code);
        }
      };

      function cleanup() {
        clearInterval(pollTimer);
        clearTimeout(overallTimer);
        activeCaptureHandler = null;
        activeJobCancelFn = null;
      }
    });

    if (submitBtn && submitEnabled) {
      submitBtn.click();
    } else if (submitBtn && !submitBtn.disabled) {
      submitBtn.click();
    } else {
      promptInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }

    return await resultPromise;
  }

  async function handleRunFlowT2I(payload) {
    const {
      jobId,
      prompt,
      aspectRatio = '1:1',
      baseImage,
      timeoutMs = 120000
    } = payload || {};

    const blocking = classifyPageBlockingError();
    if (blocking) {
      throw Object.assign(new Error(blocking.message), { errorCode: blocking.code });
    }

    emitProgress(jobId, 'OPENING_PROJECT', 10, 'Đang mở dự án Google Flow...');
    await ensureFlowProjectReady();
    await ensureAllMediaTabSelected();

    emitProgress(jobId, 'CONFIGURING_OPTIONS', 20, 'Đang chuyển sang chế độ Hình ảnh (Nano Banana)...');
    const cfgInfo = await configureFlowImageSettings({ aspectRatio, outputsCount: 1 });
    await sleep(450);
    await clearExistingAttachments();

    let attachDiag = null;
    if (baseImage?.base64) {
      emitProgress(jobId, 'ATTACHING_MEDIA', 28, 'Đang đính kèm ảnh gốc để giữ đồng nhất khuôn mặt...');
      attachDiag = await attachImagesToFlow([baseImage], 'ingredients');
      await sleep(350);
    }

    const promptInput = findPromptInput();
    if (!promptInput) {
      throw Object.assign(new Error('Không tìm thấy ô nhập prompt trên Google Flow.'), {
        errorCode: 'UI_SELECTOR_MISMATCH'
      });
    }

    const resolveImageUrlForHub = async (url) => {
      if (!url || !url.startsWith('blob:')) return url;
      try {
        const res = await fetch(url);
        const blob = await res.blob();
        return await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : url);
          reader.onerror = () => resolve(url);
          reader.readAsDataURL(blob);
        });
      } catch {
        return url;
      }
    };

    const collectLargeDomImages = () => {
      const promptBar = getPromptBarContainer();
      return Array.from(document.querySelectorAll('img'))
        .filter((img) => {
          if (!window.__VEO_FLOW_HELPERS__.isVisible(img)) return false;
          if (promptBar && promptBar !== document.body && promptBar.contains(img)) return false;
          const r = img.getBoundingClientRect();
          const alt = (img.alt || '').toLowerCase();
          if (alt.includes('video') || alt.includes('dòng thời gian')) return false;
          const src = img.currentSrc || img.src || '';
          if (
            !src ||
            src.includes('gstatic.com') ||
            src.includes('ogw/') ||
            src.includes('=s96-c') ||
            src.includes('=s64-c') ||
            src.includes('=s32-c')
          ) {
            return false;
          }
          if (!img.complete || img.naturalWidth < 100) return false;
          return r.width >= 80 && r.height >= 80;
        })
        .map((img) => img.currentSrc || img.src || '');
    };

    const existingDomImgs = new Set(collectLargeDomImages());
    const existingNetImgs = new Set(recentNetworkState.imageUrls);

    emitProgress(jobId, 'SUBMITTING_PROMPT', 35, 'Đang tạo ảnh mẫu bằng Nano Banana...');
    await setInputText(promptInput, prompt);
    await sleep(450);

    const { btn: submitBtn, enabled: submitEnabled } = await waitForSubmitButtonEnabled(promptInput, 3500);
    const promptLen = (promptInput.innerText || promptInput.value || '').trim().length;
    let promptLenAfterClick = null;
    let submitDiag = null;

    const resultPromise = new Promise((resolve, reject) => {
      let settled = false;
      const startedAt = Date.now();
      const finishErr = (msg, code = 'UNKNOWN') => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(Object.assign(new Error(msg), { errorCode: code }));
      };
      const finishOk = async (urls) => {
        if (settled) return;
        settled = true;
        cleanup();
        const resolvedUrls = await Promise.all(urls.map((u) => resolveImageUrlForHub(u)));
        resolve({
          imageUrl: resolvedUrls[0],
          imageUrls: resolvedUrls,
          estimatedCost: cfgInfo?.estimatedCost ?? null,
          detectedCredits: recentNetworkState.credits ?? window.__VEO_FLOW_HELPERS__.extractCreditsFromDom()
        });
      };

      activeJobCancelFn = () => finishErr('Đã hủy tạo ảnh mẫu.', 'CANCELLED');

      const pollTimer = setInterval(() => {
        if (settled) return;
        const elapsedMs = Date.now() - startedAt;
        if (elapsedMs >= 5000) {
          const netNew = recentNetworkState.imageUrls.filter(
            (u) => !existingNetImgs.has(u) && !sessionCapturedImageUrls.has(u) && !u.includes('/video/')
          );
          if (netNew.length > 0) {
            for (const u of netNew) sessionCapturedImageUrls.add(u);
            void finishOk(netNew);
            return;
          }
          const domNew = collectLargeDomImages().filter(
            (u) => !existingDomImgs.has(u) && !sessionCapturedImageUrls.has(u)
          );
          if (domNew.length > 0) {
            for (const u of domNew) sessionCapturedImageUrls.add(u);
            void finishOk(domNew);
            return;
          }
        }
        const bodyTail = (document.body?.innerText || '').slice(-1500).toLowerCase();
        const sel = window.__VEO_FLOW_SELECTORS__;
        if (sel.policyErrorTexts.some((p) => bodyTail.includes(p))) {
          finishErr('Google Flow từ chối prompt tạo ảnh mẫu do chính sách nội dung.', 'POLICY_VIOLATION');
          return;
        }
        if (sel.quotaErrorTexts.some((p) => bodyTail.includes(p))) {
          finishErr('Tài khoản đã hết tín dụng Google Flow.', 'QUOTA_EXHAUSTED');
          return;
        }
        const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
        emitProgress(
          jobId,
          'GENERATING',
          Math.min(90, 35 + Math.round((elapsedSec / 35) * 55)),
          `Đang tạo ảnh mẫu (${elapsedSec}s)...`
        );
      }, 1500);

      const overallTimer = setTimeout(() => {
        const allImgs = Array.from(document.querySelectorAll('img'))
          .filter((img) => window.__VEO_FLOW_HELPERS__.isVisible(img) && img.getBoundingClientRect().width >= 40);
        const nonVideoImgs = allImgs
          .filter((img) => !(img.alt || '').toLowerCase().includes('video'))
          .slice(-6)
          .map((img) => ({
            alt: img.alt || '',
            w: Math.round(img.getBoundingClientRect().width),
            h: Math.round(img.getBoundingClientRect().height),
            natW: img.naturalWidth,
            srcHead: (img.currentSrc || img.src || '').slice(0, 75)
          }));
        const recentFetches = recentNetworkState.fetchLog.slice(-8);
        const pageErrors = recentNetworkState.pageErrors.slice(-6);
        const perfDelta = performance
          .getEntriesByType('resource')
          .slice(submitDiag?.perfCountBefore || 0)
          .map((r) => r.name.slice(0, 140))
          .slice(0, 10);
        const alerts = Array.from(
          document.querySelectorAll(
            '[role="alert"], [role="status"], mat-snack-bar-container, simple-snack-bar, .mat-mdc-snack-bar-label'
          )
        )
          .filter((el) => window.__VEO_FLOW_HELPERS__.isVisible(el))
          .map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 5);
        const bodyTail = (document.body?.innerText || '').replace(/\s+/g, ' ').slice(-300);
        finishErr(
          `Timeout ${Math.round(timeoutMs / 1000)}s chờ Google Flow tạo ảnh mẫu [submitFound=${Boolean(submitBtn)}, submitEnabled=${submitEnabled}, attachDiag=${JSON.stringify(attachDiag)}, promptLen=${promptLen}, promptLenAfterClick=${promptLenAfterClick}, submitDiag=${JSON.stringify(submitDiag)}, perfDelta=${JSON.stringify(perfDelta)}, alerts=${JSON.stringify(alerts)}, pageErrors=${JSON.stringify(pageErrors)}, allImgCount=${allImgs.length}, nonVideoImgs=${JSON.stringify(nonVideoImgs)}, recentFetches=${JSON.stringify(recentFetches)}, bodyTail=${JSON.stringify(bodyTail)}].`,
          'TIMEOUT'
        );
      }, timeoutMs);

      activeCaptureHandler = {
        onVideoCandidates: () => {},
        onImageCandidates: (urls) => {
          const filtered = urls.filter(
            (u) => !existingNetImgs.has(u) && !sessionCapturedImageUrls.has(u) && !u.includes('/video/')
          );
          if (filtered.length > 0) {
            for (const u of filtered) sessionCapturedImageUrls.add(u);
            void finishOk(filtered);
          }
        },
        onFlowError: (errPayload) => {
          const raw = errPayload?.error || errPayload?.body || `HTTP ${errPayload?.status || ''}`;
          const classified = classifyErrorText(raw);
          finishErr(classified.message, classified.code);
        }
      };

      function cleanup() {
        clearInterval(pollTimer);
        clearTimeout(overallTimer);
        activeCaptureHandler = null;
        activeJobCancelFn = null;
      }
    });

    submitDiag = await submitFlowPrompt(promptInput, submitBtn);

    setTimeout(() => {
      try {
        promptLenAfterClick = (promptInput.innerText || promptInput.value || '').trim().length;
      } catch {
        promptLenAfterClick = -1;
      }
    }, 1500);

    return await resultPromise;
  }

  // 5. Listen to commands from background.js
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
      if (msg.command === 'CHECK_HEALTH') {
        const helpers = window.__VEO_FLOW_HELPERS__;
        const blocking = classifyPageBlockingError();
        const email = helpers.extractGoogleEmailFromDom();
        if (blocking) {
          sendResponse({
            ok: true,
            data: {
              status: blocking.code,
              email,
              credits: null,
              planTier: recentNetworkState.planTier,
              message: blocking.message
            }
          });
          return;
        }
        const quotaInfo = await extractAccountCreditsViaPopover(true);
        sendResponse({
          ok: true,
          data: {
            status: 'ACTIVE',
            email,
            credits: quotaInfo.credits,
            planTier: quotaInfo.planTier,
            message: 'Đã đăng nhập Google Flow và Extension sẵn sàng!'
          }
        });
        return;
      }

      if (msg.command === 'CANCEL_JOB') {
        if (activeJobCancelFn) {
          activeJobCancelFn(msg.payload?.jobId);
        }
        sendResponse({ ok: true, data: { cancelled: true } });
        return;
      }

      if (msg.command === 'INSPECT_PAGE') {
        const openSettings = Boolean(msg.payload?.openSettings);
        const clickLatestVideo = Boolean(msg.payload?.clickLatestVideo);
        const probeVisualModes = Boolean(msg.payload?.probeVisualModes);
        const info = await inspectFlowPageDeep(openSettings, clickLatestVideo, probeVisualModes);
        sendResponse({ ok: true, data: info });
        return;
      }

      if (msg.command === 'RUN_FLOW_T2V') {
        const data = await handleRunFlowT2V(msg.payload);
        sendResponse({ ok: true, data });
        return;
      }

      if (msg.command === 'RUN_FLOW_T2I') {
        const data = await handleRunFlowT2I(msg.payload);
        sendResponse({ ok: true, data });
        return;
      }

      sendResponse({
        ok: false,
        error: `Unknown content command: ${msg.command}`,
        errorCode: 'UNKNOWN'
      });
    })().catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        errorCode: err?.errorCode || 'UNKNOWN'
      });
    });

    return true;
  });
})();
