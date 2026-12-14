(() => {
  if (window.__VEO_FLOW_SELECTORS__) return;

  window.__VEO_FLOW_SELECTORS__ = {
    newProjectTextHints: ['new project', 'create new project', 'dự án mới', 'tạo dự án mới', 'start creating'],
    videoModeHints: ['video'],
    imageModeHints: ['hình ảnh', 'image'],
    startFrameHints: ['bắt đầu', 'start'],
    uploadMediaHints: ['tải nội dung nghe nhìn lên', 'upload media', 'upload'],
    subModeHints: {
      frames: ['khung hình', 'frames', 'text to video'],
      ingredients: ['thành phần', 'ingredients']
    },
    aspectRatioHints: {
      '16:9': ['16:9', 'landscape', 'ngang'],
      '9:16': ['9:16', 'portrait', 'dọc']
    },
    resolutionHints: {
      '360p': ['360p'],
      '720p': ['720p'],
      '1080p': ['1080p']
    },
    generateButtonHints: ['bắt đầu tạo', 'arrow_forward', 'generate', 'create', 'send', 'tạo'],
    regionBlockedTexts: [
      "isn't available in your country",
      'not available in your region',
      'flow is currently available',
      'join waitlist',
      'chưa khả dụng ở quốc gia',
      'không khả dụng tại khu vực'
    ],
    policyErrorTexts: [
      'violates our policies',
      'unsafe',
      'content policy',
      'against our guidelines',
      'cannot generate',
      'vi phạm chính sách'
    ],
    quotaErrorTexts: [
      'out of credits',
      'insufficient credits',
      'not enough credits',
      'credit limit',
      'daily limit',
      'quota exceeded',
      'hết tín dụng',
      'không đủ tín dụng'
    ]
  };

  function isVisible(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function extractGoogleEmailFromDom() {
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
    for (const el of document.querySelectorAll('[aria-label*="@"], img[alt*="@"], [title*="@"], [data-email]')) {
      const candidate =
        el.getAttribute('data-email') ||
        el.getAttribute('aria-label') ||
        el.getAttribute('alt') ||
        el.getAttribute('title') ||
        '';
      const m = candidate.match(emailRegex);
      if (m) return m[0];
    }
    const bodyText = document.body?.innerText || '';
    const m = bodyText.match(emailRegex);
    return m ? m[0] : null;
  }

  function extractCreditsFromDom() {
    const candidates = Array.from(
      document.querySelectorAll('button, span, div, p, a, [aria-label*="credit" i], [aria-label*="tín dụng" i]')
    );
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const txt = (el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim();
      if (!txt || txt.length > 80) continue;
      // Avoid matching "Quá trình tạo sẽ tốn 24 tín dụng" (generation cost, not balance)
      if (/tốn|cost|will use|spend/i.test(txt)) continue;
      const m =
        txt.match(/^(\d[\d,.]{0,8})\s*(?:AI\s*)?(?:credits?|tín dụng)$/i) ||
        txt.match(/(?:credits?|tín dụng):\s*(\d[\d,.]{0,8})/i);
      if (m) {
        const num = Number(m[1].replace(/[,.]/g, ''));
        if (Number.isFinite(num)) return num;
      }
    }
    return null;
  }

  function extractGenerationCostFromDom() {
    const txt = document.body?.innerText || '';
    const m =
      txt.match(/(?:sẽ tốn|will cost|cost)\s*(\d+)\s*(?:tín dụng|credits?)/i) ||
      txt.match(/(\d+)\s*(?:tín dụng|credits?)\s*(?:mỗi lần|per generation)/i);
    return m ? Number(m[1]) : null;
  }

  function inspectFlowPage() {
    const url = window.location.href;
    const buttons = Array.from(document.querySelectorAll('button, [role="button"], a[role="button"]'))
      .filter(isVisible)
      .slice(0, 60)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80),
        ariaLabel: el.getAttribute('aria-label') || '',
        role: el.getAttribute('role') || '',
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true')
      }));

    const inputs = Array.from(
      document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"], input[type="range"]')
    )
      .filter(isVisible)
      .slice(0, 15)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || '',
        placeholder: el.getAttribute('placeholder') || el.getAttribute('aria-label') || '',
        min: el.getAttribute('min') || '',
        max: el.getAttribute('max') || '',
        step: el.getAttribute('step') || '',
        value: el.value ?? '',
        id: el.id || ''
      }));

    const videos = Array.from(document.querySelectorAll('video'))
      .map((v) => v.currentSrc || v.src || v.querySelector('source')?.src || '')
      .filter(Boolean);

    const mediaResources = performance
      .getEntriesByType('resource')
      .map((r) => r.name)
      .filter(
        (n) =>
          n.includes('mp4') ||
          n.includes('video') ||
          n.includes('aisandbox') ||
          n.includes('storage.googleapis') ||
          n.includes('googleusercontent') ||
          n.includes('/fx/') ||
          n.includes('media')
      )
      .slice(-30);

    const allImgs = Array.from(document.querySelectorAll('img'))
      .filter((img) => isVisible(img) && img.getBoundingClientRect().width >= 40)
      .map((img) => ({
        src: (img.currentSrc || img.src || '').slice(0, 180),
        alt: img.alt || '',
        w: Math.round(img.getBoundingClientRect().width),
        h: Math.round(img.getBoundingClientRect().height),
        natW: img.naturalWidth,
        complete: img.complete
      }));
    const imgs = allImgs.length <= 20 ? allImgs : [...allImgs.slice(0, 5), ...allImgs.slice(-15)];

    return {
      url,
      title: document.title,
      email: extractGoogleEmailFromDom(),
      credits: extractCreditsFromDom(),
      generationCost: extractGenerationCostFromDom(),
      isLoginPage: url.includes('accounts.google.com') || url.includes('flow.google.com/about'),
      isFlowPage:
        (url.includes('flow.google.com') && !url.includes('/about')) ||
        (url.includes('labs.google') && url.includes('flow')),
      isFlowProject: url.includes('/project/'),
      visibleButtons: buttons,
      visibleInputs: inputs,
      existingVideosCount: videos.length,
      sampleVideoUrls: videos.slice(0, 5),
      totalMediaImages: allImgs.length,
      visibleMediaImages: imgs,
      mediaResources,
      bodyTextSample: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 1200)
    };
  }

  window.__VEO_FLOW_HELPERS__ = {
    isVisible,
    extractGoogleEmailFromDom,
    extractCreditsFromDom,
    extractGenerationCostFromDom,
    inspectFlowPage
  };
})();
