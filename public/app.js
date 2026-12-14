let cachedAccounts = [];
let cachedModels = [];
let cachedLibrary = [];
let cachedProjects = [];
let activeProjectId = localStorage.getItem('veo_active_project_id') || '';
let activeProjectDetail = null;
let selectedAspectRatio = '16:9';
let selectedResolution = '360p';
let selectedOutputsCount = 1;
let selectedSubMode = 'frames';
let activeSingleJobId = null;
let selectedForStitch = new Set();
let projectRoot = '<PATH_TO_AI_STUDIO_VEO_HUB>';
let uiWs = null;
let importScriptFilename = '';
let gridDensity = localStorage.getItem('veo_grid_density') || 'normal';
let scenePreviewTakeMap = new Map();
let cachedVisibleLibrary = [];
let lightboxState = { mode: null, index: 0, items: [], promptVisible: false };
let visualBibleExpanded = localStorage.getItem('veo_visual_bible_open') === 'true';
let pendingUploadAssetId = '';
let generatingAssetIds = new Set();
let sceneEditSelectedRefs = [];

function getGridClass(isPortrait, density) {
  if (isPortrait) {
    if (density === 'compact') {
      return 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-3';
    }
    if (density === 'large') {
      return 'grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5';
    }
    return 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3';
  }
  if (density === 'compact') {
    return 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3';
  }
  if (density === 'large') {
    return 'grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4';
  }
  return 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3';
}

function setGridDensity(density) {
  gridDensity = density === 'compact' || density === 'large' ? density : 'normal';
  localStorage.setItem('veo_grid_density', gridDensity);
  syncDensityButtons();
  if (activeProjectDetail) renderActiveProjectDetail();
  if (cachedLibrary.length > 0) renderLibraryFiltered();
}

function syncDensityButtons() {
  for (const prefix of ['projDensity', 'libDensity']) {
    for (const mode of ['compact', 'normal', 'large']) {
      const btn = document.getElementById(`${prefix}-${mode}`);
      if (btn) btn.classList.toggle('active', mode === gridDensity);
    }
  }
}

const VIEW_TITLES = {
  accounts: 'Tài khoản Google AI & Quản lý Quota Flow',
  projects: 'Quản lý Dự án & Thứ tự Cảnh Quay (Storyboard)',
  generate: 'Tạo Video Text-to-Video (Google Flow Veo)',
  library: 'Thư viện Video Output (.mp4)',
  stitcher: 'Ghép Video & Âm Thanh (Phase 2)',
  mcp: 'Kết nối Antigravity (MCP) & Cài đặt Studio'
};

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function switchView(viewName) {
  for (const name of ['accounts', 'projects', 'generate', 'library', 'stitcher', 'mcp']) {
    document.getElementById(`view-${name}`).classList.toggle('hidden', name !== viewName);
    document.getElementById(`nav-${name}`).classList.toggle('active', name === viewName);
  }
  document.getElementById('viewTitle').textContent = VIEW_TITLES[viewName] || '';
  if (viewName === 'projects') loadProjects();
  if (viewName === 'generate') {
    loadProjects();
    refreshJobs();
  }
  if (viewName === 'library') {
    loadProjects();
    loadLibrary();
  }
  if (viewName === 'stitcher') renderStitchSelection();
}

function selectAspectRatio(ratio) {
  selectedAspectRatio = ratio;
  document.getElementById('ratioBtn-16-9').classList.toggle('active', ratio === '16:9');
  document.getElementById('ratioBtn-9-16').classList.toggle('active', ratio === '9:16');
}

function selectResolution(res) {
  selectedResolution = res;
  for (const r of ['360p', '720p', '1080p']) {
    document.getElementById(`resBtn-${r}`).classList.toggle('active', r === res);
  }
}

function selectOutputsCount(cnt) {
  selectedOutputsCount = cnt;
  for (const c of [1, 2, 3, 4]) {
    document.getElementById(`countBtn-${c}`).classList.toggle('active', c === cnt);
  }
}

function selectSubMode(mode) {
  selectedSubMode = mode;
  document.getElementById('subModeBtn-frames').classList.toggle('active', mode === 'frames');
  document.getElementById('subModeBtn-ingredients').classList.toggle('active', mode === 'ingredients');
}

function statusBadge(status) {
  const map = {
    ACTIVE: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    NEED_LOGIN: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    QUOTA_EXHAUSTED: 'bg-orange-500/15 text-orange-400 border-orange-500/30',
    RATE_LIMITED: 'bg-red-500/15 text-red-400 border-red-500/30',
    REGION_BLOCKED: 'bg-purple-500/15 text-purple-400 border-purple-500/30',
    DISABLED: 'bg-gray-500/15 text-gray-400 border-gray-500/30'
  };
  return `<span class="text-[10px] px-2 py-0.5 rounded-full border font-semibold ${map[status] || map.DISABLED}">${escapeHtml(status)}</span>`;
}

function updatePoolStats(pool) {
  if (!pool) return;
  document.getElementById('statActive').textContent = pool.activeAccounts ?? 0;
  document.getElementById('statTotal').textContent = pool.totalAccounts ?? 0;
  document.getElementById('statCredits').textContent = pool.totalFlowCredits ?? 0;
  document.getElementById('statExt').textContent = pool.connectedExtensions ?? 0;
  document.getElementById('statJobs').textContent = pool.activeJobs ?? 0;
  document.getElementById('statWarm').textContent = pool.warmWorkers ?? 0;
}

let latestUpdateInfo = null;
let updateCheckInFlight = false;

async function loadHealthAndSettings() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    if (data.version) {
      const sideVer = document.getElementById('sidebarVersionBtn');
      if (sideVer) sideVer.textContent = `v${data.version}`;
      const curVer = document.getElementById('updCurrentVersion');
      if (curVer) curVer.textContent = `v${data.version}`;
    }
    const curCommit = document.getElementById('updCurrentCommit');
    if (curCommit) curCommit.textContent = data.commit || (data.gitAvailable ? 'local' : 'no-git');
    if (data.projectRoot) {
      projectRoot = data.projectRoot;
      renderMcpConfig();
    }
    if (data.settings) {
      document.getElementById('setOutputDir').value = data.settings.outputDir || '';
      document.getElementById('setBrowserEngine').value = data.settings.defaultBrowserEngine || 'chromium';
      document.getElementById('setMinimizeToTray').checked = Boolean(data.settings.minimizeToTray);
      if (data.settings.defaultAspectRatio) selectAspectRatio(data.settings.defaultAspectRatio);
      if (data.settings.defaultResolution) selectResolution(data.settings.defaultResolution);
      if (data.settings.defaultOutputsCount) selectOutputsCount(data.settings.defaultOutputsCount);
      if (data.settings.defaultSubMode) selectSubMode(data.settings.defaultSubMode);
      if (data.settings.defaultDurationSeconds) {
        document.getElementById('singleDuration').value = data.settings.defaultDurationSeconds;
        document.getElementById('singleDurationLabel').textContent = `${data.settings.defaultDurationSeconds} giây`;
      }
    }
    updatePoolStats(data.pool);
  } catch {}
}

async function loadModels() {
  const res = await fetch('/api/models');
  const data = await res.json();
  cachedModels = data.models || [];
  const opts = cachedModels
    .map((m) => `<option value="${m.id}">${escapeHtml(m.label)}</option>`)
    .join('');
  document.getElementById('singleModel').innerHTML = opts;
  document.getElementById('batchModel').innerHTML = opts;
  document.getElementById('newProjModel').innerHTML = opts;
  document.getElementById('projRunModelOverride').innerHTML =
    '<option value="">Theo cấu hình từng cảnh</option>' + opts;
  document.getElementById('sceneEditModel').innerHTML =
    '<option value="">Theo dự án</option>' + opts;
}

async function loadAccounts() {
  const res = await fetch('/api/accounts');
  const data = await res.json();
  cachedAccounts = data.accounts || [];
  updatePoolStats(data.pool);

  const grid = document.getElementById('accountsGrid');
  if (cachedAccounts.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full studio-card p-8 text-center space-y-2">
        <p class="text-sm text-gray-200 font-medium">Chưa có tài khoản Google AI nào.</p>
        <p class="text-xs text-gray-400">Bấm <b>"+ Thêm Tài Khoản Google"</b> hoặc <b>"Import từ TTS Hub / DONGLAO"</b> để bắt đầu.</p>
      </div>`;
  } else {
    grid.innerHTML = cachedAccounts.map((acc) => {
      const rt = acc.runtime || {};
      const flowQuota = acc.quotas?.['google-flow'] || {};
      const creditsText =
        typeof flowQuota.creditsRemaining === 'number'
          ? `${flowQuota.creditsRemaining} tín dụng`
          : 'Chưa đo credit';
      const dailyUsed = flowQuota.dailyUsed || 0;
      const lastCost = typeof flowQuota.lastCreditCost === 'number' ? `${flowQuota.lastCreditCost}/lần` : '';

      const badges = [
        rt.extConnected
          ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">EXT CONNECTED</span>'
          : '<span class="text-[10px] px-2 py-0.5 rounded-full bg-gray-700/40 text-gray-400">EXT OFFLINE</span>',
        acc.isDuplicateEmail
          ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">TRÙNG EMAIL</span>'
          : '',
        flowQuota.planTier
          ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300">${escapeHtml(flowQuota.planTier)}</span>`
          : '',
        rt.busy ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-300 animate-pulse">ĐANG RENDER</span>' : '',
        rt.warm ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300">KEEP-WARM</span>' : '',
        rt.loggingIn ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 animate-pulse">ĐANG ĐĂNG NHẬP</span>' : ''
      ].filter(Boolean).join(' ');

      return `
        <div class="studio-card p-4 flex flex-col justify-between gap-3 ${rt.busy ? 'border-cyan-400/60' : ''}">
          <div class="space-y-2">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="text-sm font-semibold text-white truncate">${escapeHtml(acc.label)}</div>
                <div class="text-xs text-cyan-300 truncate">${escapeHtml(acc.email)}</div>
              </div>
              ${statusBadge(acc.status)}
            </div>
            <div class="flex flex-wrap gap-1.5">${badges}</div>
            <div class="text-[11px] text-gray-400 grid grid-cols-3 gap-1 pt-1">
              <span>Flow: <b class="text-cyan-300">${escapeHtml(creditsText)}</b></span>
              <span>Hôm nay: <b class="text-gray-200">${dailyUsed}</b>${lastCost ? ` (${escapeHtml(lastCost)})` : ''}</span>
              <span>Tổng: <b class="text-gray-200">${acc.totalGenerated || 0}</b> clip</span>
            </div>
            ${acc.lastError ? `<div class="text-[11px] text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg p-2 break-words">${escapeHtml(acc.lastError)}</div>` : ''}
          </div>
          <div class="flex flex-wrap gap-1.5 pt-2 border-t border-[#232836]">
            <button onclick="loginAccount('${acc.id}')" class="flex-1 py-1.5 px-2 rounded-lg bg-[#1d222e] hover:bg-[#272f40] text-xs text-white transition">
              🔑 Đăng Nhập
            </button>
            <button onclick="checkAccount('${acc.id}')" class="py-1.5 px-2.5 rounded-lg bg-[#1d222e] hover:bg-[#272f40] text-xs text-gray-200 transition" title="Kiểm tra đăng nhập & credit">
              🩺 Kiểm Tra
            </button>
            <button onclick="inspectAccount('${acc.id}')" class="py-1.5 px-2.5 rounded-lg bg-[#1d222e] hover:bg-[#272f40] text-xs text-cyan-300 transition" title="Inspect DOM Google Flow">
              🔍 Inspect
            </button>
            <button onclick="resetQuota('${acc.id}')" class="py-1.5 px-2.5 rounded-lg bg-[#1d222e] hover:bg-[#272f40] text-xs text-amber-300 transition" title="Reset Quota / Cooldown">
              ♻️
            </button>
            <button onclick="deleteAccount('${acc.id}')" class="py-1.5 px-2.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-xs text-red-400 transition" title="Xóa profile">
              🗑️
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  const sel = document.getElementById('singleAccount');
  const prev = sel.value;
  sel.innerHTML =
    '<option value="">Tự động xoay tua (Round-Robin)</option>' +
    cachedAccounts
      .filter((a) => a.status === 'ACTIVE')
      .map((a) => `<option value="${a.id}">${escapeHtml(a.label)} (${escapeHtml(a.email)})</option>`)
      .join('');
  sel.value = prev;
}

let textInputResolver = null;
let textInputRequireNonEmpty = false;

function openTextInputModal({
  title = 'Nhập thông tin',
  description = '',
  label = 'Giá trị',
  placeholder = '',
  defaultValue = '',
  confirmText = 'Xác nhận',
  requireNonEmpty = false
} = {}) {
  const modal = document.getElementById('textInputModal');
  const titleEl = document.getElementById('textInputModalTitle');
  const descEl = document.getElementById('textInputModalDesc');
  const labelEl = document.getElementById('textInputModalLabel');
  const fieldEl = document.getElementById('textInputModalField');
  const confirmBtn = document.getElementById('textInputModalConfirmBtn');

  if (typeof textInputResolver === 'function') {
    const prevResolve = textInputResolver;
    textInputResolver = null;
    prevResolve(null);
  }

  textInputRequireNonEmpty = Boolean(requireNonEmpty);
  titleEl.textContent = title;
  if (description) {
    descEl.textContent = description;
    descEl.classList.remove('hidden');
  } else {
    descEl.textContent = '';
    descEl.classList.add('hidden');
  }
  labelEl.textContent = label;
  confirmBtn.textContent = confirmText;
  fieldEl.placeholder = placeholder;
  fieldEl.value = defaultValue ?? '';
  modal.classList.remove('hidden');

  setTimeout(() => {
    fieldEl.focus();
    fieldEl.select();
  }, 20);

  return new Promise((resolve) => {
    textInputResolver = resolve;
  });
}

function closeTextInputModal(value = null) {
  const modal = document.getElementById('textInputModal');
  if (modal) modal.classList.add('hidden');
  const resolve = textInputResolver;
  textInputResolver = null;
  if (typeof resolve === 'function') resolve(value);
}

function confirmTextInputModal() {
  const fieldEl = document.getElementById('textInputModalField');
  const val = fieldEl ? fieldEl.value : '';
  if (textInputRequireNonEmpty && !val.trim()) {
    showToast('Vui lòng nhập giá trị trước khi xác nhận.');
    fieldEl?.focus();
    return;
  }
  closeTextInputModal(val);
}

async function addAccount() {
  const label = await openTextInputModal({
    title: '➕ Thêm Tài Khoản Google AI',
    description: 'Mỗi tài khoản dùng một hồ sơ Chrome độc lập kèm Extension kết nối Google Flow.',
    label: 'Tên gợi nhớ cho tài khoản (tùy chọn)',
    placeholder: 'VD: Acc Veo Pro 01 (để trống để tự đặt tên)',
    defaultValue: '',
    confirmText: 'Mở Chrome & Đăng Nhập',
    requireNonEmpty: false
  });
  if (label === null) return;

  try {
    const res = await fetch('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: label.trim() || undefined, openLogin: true })
    });
    const data = await res.json();
    if (data.ok) {
      showToast('Đã mở Chromium kèm Extension! Hãy đăng nhập Google Flow xong thì đóng cửa sổ trình duyệt.');
      loadAccounts();
    } else {
      showToast('Lỗi: ' + (data.error || 'Không thể tạo tài khoản.'));
    }
  } catch (err) {
    showToast('Lỗi kết nối khi thêm tài khoản: ' + (err?.message || err));
  }
}

async function loginAccount(id) {
  const res = await fetch(`/api/accounts/${id}/login`, { method: 'POST' });
  const data = await res.json();
  if (data.ok) {
    showToast('Đã mở cửa sổ đăng nhập Google Flow. Đăng nhập xong hãy đóng cửa sổ.');
    loadAccounts();
  } else {
    showToast('Lỗi: ' + data.error);
  }
}

async function checkAccount(id) {
  showToast('Đang mở Chromium kiểm tra phiên Google Flow & Extension...');
  const res = await fetch(`/api/accounts/${id}/check`, { method: 'POST' });
  const data = await res.json();
  showToast(data.ok ? `${data.status}: ${data.message}` : `Lỗi: ${data.error}`);
  loadAccounts();
}

async function checkAllAccounts() {
  const btn = document.getElementById('btnCheckAll');
  btn.disabled = true;
  btn.textContent = '⏳ Đang kiểm tra tất cả profile...';
  try {
    const res = await fetch('/api/accounts/check-all', { method: 'POST' });
    const data = await res.json();
    if (data.ok) {
      showToast(`Kiểm tra xong ${data.total} tài khoản: ${data.active} ACTIVE • ${data.needLogin} NEED_LOGIN • ${data.errors} lỗi.`);
    } else {
      showToast('Lỗi kiểm tra: ' + data.error);
    }
    loadAccounts();
  } finally {
    btn.disabled = false;
    btn.textContent = '🩺 Kiểm Tra Tất Cả & Quota';
  }
}

async function inspectAccount(id) {
  showToast('Đang chụp cấu trúc DOM & bảng cài đặt Google Flow qua Extension...');
  const res = await fetch(`/api/accounts/${id}/inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ openSettings: true })
  });
  const data = await res.json();
  if (!data.ok) {
    showToast('Lỗi Inspect: ' + data.error);
    return;
  }
  document.getElementById('inspectOutput').textContent = JSON.stringify(data.inspection, null, 2);
  document.getElementById('inspectModal').classList.remove('hidden');
}

function closeInspectModal() {
  document.getElementById('inspectModal').classList.add('hidden');
}

async function resetQuota(id) {
  await fetch(`/api/accounts/${id}/reset-quota`, { method: 'POST' });
  showToast('Đã reset trạng thái quota/cooldown của tài khoản.');
  loadAccounts();
}

async function deleteAccount(id) {
  if (!confirm('Xóa tài khoản này và thư mục profile tương ứng?')) return;
  await fetch(`/api/accounts/${id}`, { method: 'DELETE' });
  showToast('Đã xóa tài khoản.');
  loadAccounts();
}

async function importAccounts(source) {
  const endpoint = source === 'tts' ? '/api/accounts/import-tts' : '/api/accounts/import-donglao';
  const res = await fetch(endpoint, { method: 'POST' });
  const data = await res.json();
  showToast(`Đã import ${data.imported?.length || 0} profile (bỏ qua ${data.skipped || 0}). Bấm 🔑 Đăng Nhập để kích hoạt lại phiên trong Chromium.`);
  loadAccounts();
}

async function closeAllWorkers() {
  await fetch('/api/workers/close-all', { method: 'POST' });
  showToast('Đã đóng toàn bộ Chromium chạy ngầm.');
  loadAccounts();
}

function renderSingleJobState(job) {
  const box = document.getElementById('singleResult');
  const btn = document.getElementById('btnSingleRun');
  if (!job) return;
  box.classList.remove('hidden');

  const pct = Math.max(0, Math.min(100, Number(job.progressPercent || 0)));

  if (job.status === 'COMPLETED') {
    btn.disabled = false;
    btn.textContent = '🚀 Tạo Video Veo';
    const videoUrl = job.videoUrl || (job.libraryItemId ? `/api/video/${encodeURIComponent(job.libraryItemId)}` : '');
    box.innerHTML = `
      <div class="text-emerald-400 font-semibold flex items-center justify-between">
        <span>✅ Hoàn tất (${job.durationSeconds ? job.durationSeconds + 's • ' : ''}${((job.elapsedMs || 0) / 1000).toFixed(1)}s • ${escapeHtml(job.accountEmail || '')})</span>
        ${typeof job.creditCost === 'number' ? `<span class="text-amber-300">-${job.creditCost} tín dụng</span>` : ''}
      </div>
      ${videoUrl ? `<video controls class="w-full rounded-lg bg-black max-h-72" src="${videoUrl}"></video>` : ''}
      <div class="flex items-center justify-between gap-2 text-gray-400">
        <code class="truncate">${escapeHtml(job.mp4Path || '')}</code>
        <button onclick="showInExplorer('${escapeHtml(job.mp4Path || '').replace(/\\/g, '\\\\')}')" class="shrink-0 px-2.5 py-1 rounded bg-[#1d222e] text-gray-200 hover:text-white">
          📂 Explorer
        </button>
      </div>
    `;
    loadLibrary();
    loadAccounts();
    return;
  }

  if (job.status === 'FAILED' || job.status === 'CANCELLED') {
    btn.disabled = false;
    btn.textContent = '🚀 Tạo Video Veo';
    box.innerHTML = `
      <div class="${job.status === 'CANCELLED' ? 'text-amber-400' : 'text-red-400'} font-semibold">
        ${job.status === 'CANCELLED' ? '⏹️ Đã hủy' : '❌ Thất bại'} (${escapeHtml(job.errorCode || 'ERROR')})
      </div>
      <div class="text-gray-300 break-words">${escapeHtml(job.error || job.phaseMessage || 'Lỗi không xác định')}</div>
    `;
    loadAccounts();
    return;
  }

  box.innerHTML = `
    <div class="space-y-2">
      <div class="flex items-center justify-between text-cyan-300 font-medium gap-2">
        <span>⏳ ${escapeHtml(job.phaseMessage || 'Đang xử lý...')}</span>
        <div class="flex items-center gap-2 shrink-0">
          <span>${pct}%</span>
          <button onclick="cancelJob('${job.jobId}')" class="px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-[11px] text-red-300">
            ✕ Hủy
          </button>
        </div>
      </div>
      <div class="w-full h-2.5 rounded-full bg-[#1a1f2b] overflow-hidden">
        <div class="h-full bg-gradient-to-r from-cyan-400 to-blue-500 transition-all duration-500" style="width: ${pct}%"></div>
      </div>
      <div class="text-[11px] text-gray-400 flex justify-between">
        <span>Model: ${escapeHtml(job.model)} • ${escapeHtml(job.resolution)} • ${job.durationSecondsTarget}s • x${job.outputsCount}</span>
        <span>${job.accountEmail ? escapeHtml(job.accountEmail) : 'Đang chọn tài khoản...'}</span>
      </div>
    </div>
  `;
}

async function runSingleVeo() {
  const promptText = document.getElementById('singlePrompt').value.trim();
  const model = document.getElementById('singleModel').value;
  const durationSeconds = Number(document.getElementById('singleDuration').value || 8);
  const accountId = document.getElementById('singleAccount').value || undefined;
  const projectId = document.getElementById('singleProject').value || undefined;
  const sceneRaw = Number(document.getElementById('singleSceneNumber').value || 0);
  const sceneNumber = sceneRaw > 0 ? sceneRaw : undefined;
  if (!promptText) return showToast('Vui lòng nhập prompt mô tả video.');

  const btn = document.getElementById('btnSingleRun');
  btn.disabled = true;
  btn.textContent = '⏳ Đang tạo video (theo dõi tiến độ bên dưới)...';

  const res = await fetch('/api/veo/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt: promptText,
      aspectRatio: selectedAspectRatio,
      model,
      resolution: selectedResolution,
      durationSeconds,
      outputsCount: selectedOutputsCount,
      subMode: selectedSubMode,
      accountId,
      projectId,
      sceneNumber,
      wait: false
    })
  });
  const data = await res.json();
  if (data.ok && data.job) {
    activeSingleJobId = data.job.jobId;
    renderSingleJobState(data.job);
    refreshJobs();
  } else {
    btn.disabled = false;
    btn.textContent = '🚀 Tạo Video Veo';
    showToast('Lỗi: ' + (data.error || 'Không gửi được job'));
  }
}

async function runBatchVeo() {
  const raw = document.getElementById('batchPrompts').value.trim();
  const aspectRatio = document.getElementById('batchRatio').value;
  const model = document.getElementById('batchModel').value;
  const resolution = document.getElementById('batchResolution').value;
  const concurrency = Number(document.getElementById('batchConcurrency').value || 2);
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return showToast('Vui lòng nhập ít nhất 1 dòng prompt.');

  const res = await fetch('/api/veo/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: lines.map((prompt) => ({ prompt, aspectRatio, model, resolution, outputsCount: 1 })),
      concurrency,
      wait: false
    })
  });
  const data = await res.json();
  if (data.ok) {
    showToast(`Đã đưa ${data.total} cảnh vào hàng đợi song song (${data.concurrencyUsed} luồng)!`);
    refreshJobs();
  } else {
    showToast('Lỗi batch: ' + data.error);
  }
}

async function cancelJob(jobId) {
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
  const data = await res.json();
  if (data.ok) {
    showToast('Đã gửi yêu cầu hủy job.');
    refreshJobs();
  }
}

async function clearFinishedJobs(scope = 'failed') {
  const res = await fetch(`/api/jobs?scope=${encodeURIComponent(scope)}`, { method: 'DELETE' });
  const data = await res.json();
  if (data.ok) {
    showToast(`Đã dọn ${data.removed || 0} job lỗi/đã hủy.`);
    refreshJobs();
  }
}

async function refreshJobs() {
  try {
    const res = await fetch('/api/jobs?limit=30');
    const data = await res.json();
    updatePoolStats(data.pool);
    const list = document.getElementById('jobsList');
    const jobs = data.jobs || [];
    if (jobs.length === 0) {
      list.innerHTML = '<div class="text-gray-500">Chưa có job tạo video nào.</div>';
      return;
    }
    list.innerHTML = jobs.map((j) => {
      const color =
        j.status === 'COMPLETED'
          ? 'text-emerald-400'
          : j.status === 'FAILED'
            ? 'text-red-400'
            : j.status === 'CANCELLED'
              ? 'text-amber-400'
              : 'text-cyan-300';
      const pct = Math.max(0, Math.min(100, Number(j.progressPercent || 0)));
      const isActive = j.status !== 'COMPLETED' && j.status !== 'FAILED' && j.status !== 'CANCELLED';
      return `
        <div class="rounded-xl bg-[#0f1218] border border-[#242a38] p-3 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div class="min-w-0 flex-1 space-y-1.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-semibold ${color}">${escapeHtml(j.status)}</span>
              <span class="text-gray-400">${escapeHtml(j.model)} • ${escapeHtml(j.aspectRatio)} • ${escapeHtml(j.resolution || '360p')} • x${j.outputsCount || 1}</span>
              ${j.accountEmail ? `<span class="text-gray-500">• ${escapeHtml(j.accountEmail)}</span>` : ''}
              ${j.phaseMessage && isActive ? `<span class="text-cyan-300/90">• ${escapeHtml(j.phaseMessage)} (${pct}%)</span>` : ''}
              ${isActive ? `<button onclick="cancelJob('${j.jobId}')" class="ml-auto px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 text-[10px] text-red-300">✕ Hủy</button>` : ''}
            </div>
            ${isActive ? `
              <div class="w-full h-1.5 rounded-full bg-[#1a1f2b] overflow-hidden">
                <div class="h-full bg-cyan-400 transition-all duration-500" style="width: ${pct}%"></div>
              </div>` : ''}
            <div class="text-gray-300 truncate">${escapeHtml(j.prompt)}</div>
            ${j.error ? `<div class="${j.status === 'CANCELLED' ? 'text-amber-300' : 'text-red-400'}">${escapeHtml(j.error)}</div>` : ''}
          </div>
          ${j.videoUrl ? `<video controls class="h-24 w-44 rounded-lg bg-black shrink-0" src="${j.videoUrl}"></video>` : ''}
        </div>
      `;
    }).join('');
  } catch {}
}

function sceneShotTag(num) {
  return `S${String(Math.max(1, Number(num || 1))).padStart(2, '0')}`;
}

function getApprovedTakeSet() {
  const set = new Set();
  for (const p of cachedProjects) {
    for (const s of p.scenes || []) {
      if (s.selectedTakeId) set.add(s.selectedTakeId);
    }
  }
  return set;
}

async function loadLibrary() {
  try {
    const projectId = document.getElementById('libFilterProject')?.value || 'all';
    const sortBy = document.getElementById('libSortBy')?.value || 'newest';
    const qs = new URLSearchParams({ sortBy });
    if (projectId && projectId !== 'all') qs.set('projectId', projectId);

    const res = await fetch(`/api/library?${qs.toString()}`);
    const data = await res.json();
    cachedLibrary = data.items || [];
    if (projectId === 'all') {
      document.getElementById('navLibBadge').textContent = String(cachedLibrary.length);
    }
    renderLibraryFiltered();
  } catch {}
}

function renderLibraryFiltered() {
  const q = (document.getElementById('libSearch').value || '').toLowerCase().trim();
  const ratio = document.getElementById('libFilterRatio').value;
  const favOnly = document.getElementById('libFilterFav').checked;
  const approvedSet = getApprovedTakeSet();

  const items = cachedLibrary.filter((item) => {
    if (ratio !== 'all' && item.aspectRatio !== ratio) return false;
    if (favOnly && !item.favorite) return false;
    if (q) {
      const shotStr = typeof item.sceneNumber === 'number' ? sceneShotTag(item.sceneNumber) : '';
      const hay = `${item.title} ${item.prompt} ${item.filename} ${item.projectCode || ''} ${item.projectName || ''} ${shotStr} ${item.sceneTitle || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const grid = document.getElementById('libraryGrid');
  cachedVisibleLibrary = items;
  if (items.length === 0) {
    grid.className = 'grid grid-cols-1';
    grid.innerHTML = `
      <div class="col-span-full studio-card p-8 text-center text-xs text-gray-400">
        Chưa có video nào khớp bộ lọc. Hãy tạo video ở tab <b>Dự án & Cảnh</b>, <b>Tạo Video (Veo Flow)</b> hoặc gọi qua Antigravity MCP!
      </div>`;
    return;
  }

  const portraitCount = items.filter((i) => i.aspectRatio === '9:16').length;
  const isPortraitGrid = portraitCount / items.length >= 0.6;
  grid.className = getGridClass(isPortraitGrid, gridDensity);
  const aspectCls = isPortraitGrid ? 'aspect-[9/16]' : 'aspect-video';

  grid.innerHTML = items.map((item, idx) => {
    const checked = selectedForStitch.has(item.id) ? 'checked' : '';
    const durText = item.durationSeconds ? `${item.durationSeconds.toFixed(1)}s` : '';
    const isFinalTake = approvedSet.has(item.id);
    const shotLabel = typeof item.sceneNumber === 'number' ? sceneShotTag(item.sceneNumber) : '';
    const prefixLabel = [item.projectCode, shotLabel].filter(Boolean).join(' · ');

    return `
      <div class="studio-card scene-card overflow-hidden flex flex-col ${isFinalTake ? 'border-emerald-400/50' : ''}">
        <div class="scene-video-wrap ${aspectCls}">
          <video controls preload="metadata" class="w-full h-full object-cover bg-black" src="${item.videoUrl}"></video>
          <div class="absolute top-1.5 left-1.5 flex items-center gap-1 pointer-events-auto">
            <label class="glass-badge flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] text-white cursor-pointer" title="Chọn vào danh sách ghép">
              <input type="checkbox" ${checked} onchange="toggleStitchSelect('${item.id}', this.checked)" class="accent-cyan-400" />
              ${prefixLabel ? `<span class="font-bold text-cyan-300">${escapeHtml(prefixLabel)}</span>` : '<span>Ghép</span>'}
            </label>
          </div>
          <div class="absolute top-1.5 right-1.5 flex items-center gap-1">
            ${durText ? `<span class="glass-badge px-1.5 py-0.5 rounded-md text-[10px] text-gray-200 pointer-events-none">${escapeHtml(durText)}</span>` : ''}
            <button onclick="openLibraryLightbox(${idx})" title="Phóng to & duyệt nhanh"
              class="glass-badge px-1.5 py-0.5 rounded-md text-[10px] text-gray-200 hover:text-cyan-300 transition">⤢</button>
            <button onclick="toggleFavorite('${item.id}', ${!item.favorite})" title="Yêu thích"
              class="glass-badge px-1.5 py-0.5 rounded-md text-[10px] ${item.favorite ? 'text-amber-400' : 'text-gray-300 hover:text-white'}">
              ${item.favorite ? '★' : '☆'}
            </button>
          </div>
          ${isFinalTake ? '<span class="absolute bottom-9 left-1.5 px-1.5 py-0.5 rounded bg-emerald-500/90 text-[#051811] text-[9px] font-bold pointer-events-none">★ Chốt</span>' : ''}
        </div>
        <div class="px-2.5 py-2 flex items-center justify-between gap-1.5 text-[11px]">
          <div class="min-w-0 flex-1">
            <div class="text-xs font-medium text-white truncate" title="${escapeHtml(item.title)}">${escapeHtml(item.sceneTitle || item.title)}</div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button onclick="showInExplorer('${escapeHtml(item.mp4Path).replace(/\\/g, '\\\\')}')" title="Mở file trong Explorer" class="p-1 rounded bg-[#1d222e] hover:bg-[#272f40] text-gray-200 text-[10px]">📂</button>
            <button onclick="renameLibraryItem('${item.id}', '${escapeHtml(item.title).replace(/'/g, "\\'")}')" title="Đổi tên" class="p-1 rounded bg-[#1d222e] hover:bg-[#272f40] text-gray-300 text-[10px]">✏️</button>
            <button onclick="copyPath('${escapeHtml(item.mp4Path).replace(/\\/g, '\\\\')}')" title="Copy đường dẫn" class="p-1 rounded bg-[#1d222e] hover:bg-[#272f40] text-gray-300 text-[10px]">📋</button>
            <button onclick="deleteLibraryItem('${item.id}')" title="Xóa video" class="p-1 rounded bg-red-500/10 hover:bg-red-500/20 text-red-400 text-[10px]">🗑️</button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// --- Projects & Numbered Scenes ---
async function loadProjects() {
  try {
    const res = await fetch('/api/projects');
    const data = await res.json();
    cachedProjects = data.projects || [];
    document.getElementById('navProjectsBadge').textContent = String(cachedProjects.length);

    const projOpts = cachedProjects
      .map((p) => `<option value="${p.id}">[${escapeHtml(p.code)}] ${escapeHtml(p.name)} (${p.summary?.completedScenes || 0}/${p.scenes?.length || 0})</option>`)
      .join('');

    const selectEl = document.getElementById('projectSelect');
    if (selectEl) {
      selectEl.innerHTML = '<option value="">-- Chọn Dự án --</option>' + projOpts;
      if (activeProjectId && !cachedProjects.some((p) => p.id === activeProjectId)) {
        activeProjectId = '';
      }
      if (!activeProjectId && cachedProjects.length > 0) {
        activeProjectId = cachedProjects[0].id;
      }
      selectEl.value = activeProjectId;
    }

    const singleProjEl = document.getElementById('singleProject');
    if (singleProjEl) {
      const prev = singleProjEl.value;
      singleProjEl.innerHTML = '<option value="">Không gắn dự án (Video lẻ)</option>' + projOpts;
      if (prev && cachedProjects.some((p) => p.id === prev)) singleProjEl.value = prev;
    }

    const libProjEl = document.getElementById('libFilterProject');
    if (libProjEl) {
      const prev = libProjEl.value || 'all';
      libProjEl.innerHTML =
        '<option value="all">Tất cả dự án</option><option value="none">Video lẻ (ngoài dự án)</option>' + projOpts;
      libProjEl.value = prev;
    }

    const hasProjects = cachedProjects.length > 0 && Boolean(activeProjectId);
    document.getElementById('projectsEmptyState').classList.toggle('hidden', hasProjects);
    document.getElementById('projectDetailContainer').classList.toggle('hidden', !hasProjects);
    document.getElementById('projectHeaderActions').classList.toggle('hidden', !hasProjects);
    document.getElementById('projectRunToolbar').classList.toggle('hidden', !hasProjects);
    document.getElementById('projProgressText').classList.toggle('hidden', !hasProjects);

    if (hasProjects) {
      localStorage.setItem('veo_active_project_id', activeProjectId);
      await loadActiveProjectDetail();
    } else {
      activeProjectDetail = null;
    }
  } catch {}
}

function selectProject(id) {
  activeProjectId = id || '';
  localStorage.setItem('veo_active_project_id', activeProjectId);
  loadProjects();
}

async function loadActiveProjectDetail() {
  if (!activeProjectId) return;
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(activeProjectId)}`);
    const data = await res.json();
    if (!data.ok || !data.project) return;
    activeProjectDetail = data.project;
    renderActiveProjectDetail();
    if (lightboxState.mode === 'project' && !document.getElementById('videoLightboxModal').classList.contains('hidden')) {
      lightboxState.items = activeProjectDetail.scenes || [];
      renderLightbox();
    }
  } catch {}
}

function sceneStatusDotClass(status) {
  if (status === 'COMPLETED') return 'bg-emerald-400';
  if (status === 'QUEUED' || status === 'RUNNING') return 'bg-cyan-400 animate-pulse';
  if (status === 'FAILED') return 'bg-red-400';
  return 'bg-gray-500';
}

function switchPreviewTake(sceneId, takeId) {
  scenePreviewTakeMap.set(sceneId, takeId);
  renderActiveProjectDetail();
}

function renderActiveProjectDetail() {
  const p = activeProjectDetail;
  if (!p) return;
  const s = p.summary || {};

  document.getElementById('projProgressText').textContent = `${s.completedScenes || 0}/${s.totalScenes || 0} cảnh`;
  const openBtn = document.getElementById('btnOpenProjFolder');
  if (openBtn) openBtn.title = `Mở thư mục dự án: ${s.outputDir || ''}`;
  const vmSelect = document.getElementById('projVisualMode');
  if (vmSelect) vmSelect.value = p.visualMode || 'visual_locked';

  renderVisualBible();

  const list = document.getElementById('projectScenesList');
  if (!p.scenes || p.scenes.length === 0) {
    list.className = 'grid grid-cols-1';
    list.innerHTML = '<div class="col-span-full studio-card p-8 text-center text-xs text-gray-400">Dự án chưa có cảnh nào. Bấm <b>+ Thêm Cảnh</b> để thêm cảnh mới.</div>';
    return;
  }

    const isPortrait = p.defaultAspectRatio === '9:16';
    list.className = getGridClass(isPortrait, gridDensity);
    const aspectCls = isPortrait ? 'aspect-[9/16]' : 'aspect-video';
    const assetById = new Map((p.assets || []).map((a) => [a.id, a]));

    list.innerHTML = p.scenes.map((scene, idx) => {
    const shot = sceneShotTag(scene.sceneNumber);
    const takes = scene.takes || [];
    const previewTakeId = scenePreviewTakeMap.get(scene.id);
    const activeTake =
      takes.find((t) => t.id === previewTakeId) ||
      takes.find((t) => t.isSelected) ||
      takes[takes.length - 1] ||
      null;

    const job = scene.activeJob;
    const isRunning = scene.status === 'QUEUED' || scene.status === 'RUNNING';
    const pct = job ? Math.max(0, Math.min(100, Number(job.progressPercent || 0))) : 0;
    const durValue = activeTake?.durationSeconds
      ? `${activeTake.durationSeconds.toFixed(1)}s`
      : `${scene.durationSeconds || p.defaultDurationSeconds}s`;

    let visualOverlayHtml = '';
    if (typeof scene.continuityFromScene === 'number') {
      visualOverlayHtml = `<span class="glass-badge absolute bottom-9 left-1.5 px-1.5 py-0.5 rounded text-[9px] text-cyan-300 font-semibold pointer-events-none" title="Nối từ frame cuối ${sceneShotTag(scene.continuityFromScene)}">🔗 ${sceneShotTag(scene.continuityFromScene)}</span>`;
    } else if (Array.isArray(scene.referenceIds) && scene.referenceIds.length > 0) {
      const dots = scene.referenceIds.slice(0, 3).map((rid) => {
        const asset = assetById.get(rid);
        if (asset?.imageUrl) {
          return `<img src="${asset.imageUrl}" title="${escapeHtml(asset.id + ' · ' + asset.name)}" class="w-5 h-5 rounded-full object-cover border border-white/60 shadow" />`;
        }
        return `<span title="${escapeHtml(rid)} (chưa có ảnh)" class="w-5 h-5 rounded-full bg-[#1a202e]/90 border border-white/25 text-[8px] font-bold text-gray-300 flex items-center justify-center">${escapeHtml(rid.slice(0, 2))}</span>`;
      }).join('');
      visualOverlayHtml = `<div class="absolute bottom-9 left-1.5 flex items-center -space-x-1 pointer-events-none">${dots}</div>`;
    }

    const takePillsHtml = takes.length > 0
      ? `<div class="px-2 py-1.5 border-t border-[#202634] flex items-center justify-between gap-1 bg-[#11151d]">
          <div class="flex items-center gap-1 overflow-x-auto">
            ${takes.map((t, tIdx) => {
              const tNum = t.takeNumber || (tIdx + 1);
              const isShowing = activeTake && activeTake.id === t.id;
              const isApproved = Boolean(t.isSelected);
              return `<button onclick="switchPreviewTake('${scene.id}', '${t.id}')"
                class="take-pill ${isShowing ? 'active' : ''} ${isApproved ? 'approved' : ''}" title="Xem Take ${tNum}">
                ${isApproved ? '★ ' : ''}T${tNum}
              </button>`;
            }).join('')}
          </div>
          ${activeTake ? `
            <button onclick="selectSceneTake('${p.id}', '${scene.id}', '${activeTake.id}')"
              class="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold transition ${activeTake.isSelected ? 'bg-emerald-500/20 text-emerald-300' : 'bg-[#1c2230] hover:bg-[#262e40] text-gray-300'}"
              title="${activeTake.isSelected ? 'Bản chốt hiện tại' : 'Chốt Take này làm bản dựng'}">
              ${activeTake.isSelected ? '★ Chốt' : '☆ Chốt'}
            </button>` : ''}
        </div>`
      : '';

    const mediaBodyHtml = activeTake
      ? `<video controls preload="metadata" class="w-full h-full object-cover bg-black" src="${activeTake.videoUrl}"></video>`
      : `<div class="w-full h-full flex flex-col items-center justify-center p-3 text-center gap-2 bg-[#0b0e14]">
          <span class="text-lg font-bold text-gray-600">${shot}</span>
          <button onclick="runSingleProjectScene('${p.id}', '${scene.id}')" ${isRunning ? 'disabled' : ''}
            class="px-3 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-[#071317] font-semibold text-xs disabled:opacity-50 transition">
            ${isRunning ? '⏳ Đang tạo...' : '🚀 Tạo cảnh'}
          </button>
        </div>`;

    const runningOverlayHtml = isRunning
      ? `<div class="absolute inset-x-1.5 bottom-9 glass-badge rounded-lg p-2 space-y-1 text-[10px]">
          <div class="flex items-center justify-between text-cyan-300 font-semibold">
            <span class="truncate">${escapeHtml(job?.phase || 'Đang chạy')} (${pct}%)</span>
            ${job ? `<button onclick="cancelJob('${job.jobId}')" class="px-1.5 py-0.5 rounded bg-red-500/25 text-red-300 shrink-0">✕</button>` : ''}
          </div>
          <div class="w-full h-1 rounded-full bg-black/50 overflow-hidden">
            <div class="h-full bg-cyan-400 transition-all duration-300" style="width: ${pct}%"></div>
          </div>
        </div>`
      : '';

    return `
      <div class="studio-card scene-card overflow-hidden flex flex-col ${isRunning ? 'border-cyan-400/60' : activeTake?.isSelected ? 'border-emerald-400/40' : ''}">
        <div class="scene-video-wrap ${aspectCls}">
          ${mediaBodyHtml}
          <div class="glass-badge absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md flex items-center gap-1.5 pointer-events-none">
            <span class="w-1.5 h-1.5 rounded-full ${sceneStatusDotClass(scene.status)}"></span>
            <span class="text-[11px] font-bold text-white">${shot}</span>
          </div>
          <div class="absolute top-1.5 right-1.5 flex items-center gap-1">
            <span class="glass-badge px-1.5 py-0.5 rounded-md text-[10px] text-gray-200 pointer-events-none">${escapeHtml(durValue)}</span>
            ${activeTake ? `<button onclick="openProjectLightbox(${idx})" title="Phóng to & duyệt cả tập" class="glass-badge px-1.5 py-0.5 rounded-md text-[10px] text-gray-200 hover:text-cyan-300 transition">⤢</button>` : ''}
          </div>
          ${visualOverlayHtml}
          ${runningOverlayHtml}
        </div>

        ${scene.lastError ? `<div class="px-2 py-1 text-[10px] text-red-400 bg-red-500/10 truncate border-t border-red-500/20" title="${escapeHtml(scene.lastError)}">⚠ ${escapeHtml(scene.lastError)}</div>` : ''}
        ${takePillsHtml}

        <div class="px-2.5 py-2 flex items-center justify-between gap-1.5 bg-[#141821] border-t border-[#202634]">
          <div class="min-w-0 flex-1 text-xs font-medium text-gray-100 truncate" title="${shot} · ${escapeHtml(scene.title)}">
            ${escapeHtml(scene.title)}
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button onclick="runSingleProjectScene('${p.id}', '${scene.id}')" ${isRunning ? 'disabled' : ''} title="${takes.length ? 'Tạo Take mới' : 'Tạo video'}"
              class="p-1 rounded bg-[#1d222e] hover:bg-[#272f40] text-cyan-300 text-[11px] disabled:opacity-40 transition">
              ${takes.length ? '🔁' : '🚀'}
            </button>
            <button onclick="openSceneModal('${scene.id}')" title="Xem & sửa prompt cảnh"
              class="p-1 rounded bg-[#1d222e] hover:bg-[#272f40] text-gray-200 text-[11px] transition">
              ✏️
            </button>
            ${activeTake ? `<button onclick="showInExplorer('${escapeHtml(activeTake.mp4Path).replace(/\\/g, '\\\\')}')" title="Mở file trong Explorer" class="p-1 rounded bg-[#1d222e] hover:bg-[#272f40] text-gray-200 text-[11px] transition">📂</button>` : ''}
            <button onclick="deleteProjectScene('${p.id}', '${scene.id}')" title="Xóa cảnh"
              class="p-1 rounded bg-red-500/10 hover:bg-red-500/20 text-red-400 text-[11px] transition">
              🗑️
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// --- Video Lightbox ---
function openProjectLightbox(sceneIdx) {
  if (!activeProjectDetail?.scenes?.length) return;
  lightboxState = {
    mode: 'project',
    index: Math.max(0, Math.min(sceneIdx, activeProjectDetail.scenes.length - 1)),
    items: activeProjectDetail.scenes,
    promptVisible: false
  };
  document.getElementById('videoLightboxModal').classList.remove('hidden');
  renderLightbox();
}

function openLibraryLightbox(libIdx) {
  if (!cachedVisibleLibrary.length) return;
  lightboxState = {
    mode: 'library',
    index: Math.max(0, Math.min(libIdx, cachedVisibleLibrary.length - 1)),
    items: cachedVisibleLibrary,
    promptVisible: false
  };
  document.getElementById('videoLightboxModal').classList.remove('hidden');
  renderLightbox();
}

function closeVideoLightbox() {
  const modal = document.getElementById('videoLightboxModal');
  const video = document.getElementById('lightboxVideo');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  modal.classList.add('hidden');
  lightboxState.mode = null;
}

function stepLightbox(delta) {
  if (!lightboxState.items.length) return;
  const total = lightboxState.items.length;
  lightboxState.index = (lightboxState.index + delta + total) % total;
  renderLightbox();
}

function lightboxTogglePrompt() {
  lightboxState.promptVisible = !lightboxState.promptVisible;
  document.getElementById('lightboxPromptBox').classList.toggle('hidden', !lightboxState.promptVisible);
}

function getLightboxCurrentContext() {
  if (!lightboxState.mode || !lightboxState.items.length) return null;
  const entry = lightboxState.items[lightboxState.index];
  if (lightboxState.mode === 'project') {
    const takes = entry.takes || [];
    const previewId = scenePreviewTakeMap.get(entry.id);
    const take =
      takes.find((t) => t.id === previewId) ||
      takes.find((t) => t.isSelected) ||
      takes[takes.length - 1] ||
      null;
    return { kind: 'project', scene: entry, take };
  }
  return { kind: 'library', item: entry, take: entry };
}

function renderLightbox() {
  const ctx = getLightboxCurrentContext();
  if (!ctx) return;

  const videoEl = document.getElementById('lightboxVideo');
  const shotBadge = document.getElementById('lightboxShotBadge');
  const titleEl = document.getElementById('lightboxTitle');
  const metaEl = document.getElementById('lightboxMeta');
  const takesBar = document.getElementById('lightboxTakesBar');
  const approveBtn = document.getElementById('lightboxApproveBtn');
  const editBtn = document.getElementById('lightboxEditPromptBtn');
  const promptBox = document.getElementById('lightboxPromptBox');

  if (ctx.kind === 'project') {
    const sc = ctx.scene;
    const take = ctx.take;
    shotBadge.textContent = sceneShotTag(sc.sceneNumber);
    titleEl.textContent = sc.title || '';
    metaEl.textContent = take
      ? `${take.durationSeconds ? take.durationSeconds.toFixed(2) + 's' : ''} • ${take.width || '?'}x${take.height || '?'} • Take ${take.takeNumber || 1}`
      : 'Chưa có video';

    if (take?.videoUrl) {
      if (videoEl.getAttribute('src') !== take.videoUrl) {
        videoEl.src = take.videoUrl;
        videoEl.play().catch(() => {});
      }
    } else {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    }

    takesBar.innerHTML = (sc.takes || [])
      .map((t, tIdx) => {
        const tNum = t.takeNumber || (tIdx + 1);
        const active = take && take.id === t.id;
        return `<button onclick="switchPreviewTake('${sc.id}', '${t.id}'); renderLightbox();" class="take-pill ${active ? 'active' : ''} ${t.isSelected ? 'approved' : ''}">${t.isSelected ? '★ ' : ''}Take ${tNum}</button>`;
      })
      .join('');

    if (take) {
      approveBtn.classList.remove('hidden');
      approveBtn.textContent = take.isSelected ? '★ Đã chốt' : '☆ Chốt Take này';
      approveBtn.className = take.isSelected
        ? 'px-3 py-1.5 rounded-lg bg-emerald-500/25 border border-emerald-400/50 text-emerald-300 font-semibold'
        : 'px-3 py-1.5 rounded-lg bg-[#1d222e] hover:bg-[#272f40] text-gray-200 font-medium';
    } else {
      approveBtn.classList.add('hidden');
    }
    editBtn.classList.remove('hidden');
    promptBox.textContent = sc.prompt || '';
  } else {
    const item = ctx.item;
    shotBadge.textContent =
      typeof item.sceneNumber === 'number' ? sceneShotTag(item.sceneNumber) : item.aspectRatio || 'MP4';
    titleEl.textContent = item.sceneTitle || item.title || '';
    metaEl.textContent = `${item.durationSeconds ? item.durationSeconds.toFixed(2) + 's' : ''} • ${item.width || '?'}x${item.height || '?'}`;
    if (videoEl.getAttribute('src') !== item.videoUrl) {
      videoEl.src = item.videoUrl;
      videoEl.play().catch(() => {});
    }
    takesBar.innerHTML = '';
    approveBtn.classList.add('hidden');
    editBtn.classList.add('hidden');
    promptBox.textContent = item.prompt || '';
  }
  promptBox.classList.toggle('hidden', !lightboxState.promptVisible);
}

async function lightboxApproveCurrent() {
  const ctx = getLightboxCurrentContext();
  if (!ctx || ctx.kind !== 'project' || !ctx.take || !activeProjectDetail) return;
  await selectSceneTake(activeProjectDetail.id, ctx.scene.id, ctx.take.id);
}

function lightboxOpenPromptEditor() {
  const ctx = getLightboxCurrentContext();
  if (!ctx || ctx.kind !== 'project') return;
  closeVideoLightbox();
  openSceneModal(ctx.scene.id);
}

function lightboxShowInExplorer() {
  const ctx = getLightboxCurrentContext();
  const mp4Path = ctx?.take?.mp4Path;
  if (mp4Path) showInExplorer(mp4Path);
}

document.addEventListener('keydown', (ev) => {
  const inputModal = document.getElementById('textInputModal');
  if (inputModal && !inputModal.classList.contains('hidden')) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      closeTextInputModal(null);
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      confirmTextInputModal();
    }
    return;
  }

  const modal = document.getElementById('videoLightboxModal');
  if (!modal || modal.classList.contains('hidden')) return;
  if (ev.key === 'Escape') closeVideoLightbox();
  else if (ev.key === 'ArrowLeft') stepLightbox(-1);
  else if (ev.key === 'ArrowRight') stepLightbox(1);
});

async function openActiveProjectFolder() {
  const dir = activeProjectDetail?.summary?.outputDir;
  if (!dir) return;
  if (window.veoDesktop?.openFolder) {
    await window.veoDesktop.openFolder(dir);
  } else {
    copyPath(dir);
  }
}

async function deleteActiveProject() {
  if (!activeProjectDetail) return;
  if (!confirm(`Xóa dự án "${activeProjectDetail.name}" khỏi danh sách? (File MP4 trên ổ đĩa vẫn được giữ nguyên)`)) return;
  await fetch(`/api/projects/${encodeURIComponent(activeProjectDetail.id)}`, { method: 'DELETE' });
  activeProjectId = '';
  showToast('Đã xóa dự án khỏi danh sách.');
  await loadProjects();
  await loadLibrary();
}

function openNewProjectModal() {
  document.getElementById('newProjCode').value = '';
  document.getElementById('newProjName').value = '';
  document.getElementById('newProjectModal').classList.remove('hidden');
}

function closeNewProjectModal() {
  document.getElementById('newProjectModal').classList.add('hidden');
}

async function submitNewProject() {
  const code = document.getElementById('newProjCode').value.trim();
  const name = document.getElementById('newProjName').value.trim();
  const defaultModel = document.getElementById('newProjModel').value;
  const defaultAspectRatio = document.getElementById('newProjRatio').value;
  const defaultResolution = document.getElementById('newProjRes').value;
  if (!name) return showToast('Vui lòng nhập tên dự án.');

  const res = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name, defaultModel, defaultAspectRatio, defaultResolution })
  });
  const data = await res.json();
  if (data.ok && data.project) {
    activeProjectId = data.project.id;
    closeNewProjectModal();
    showToast(`Đã tạo dự án ${data.project.code}!`);
    loadProjects();
  } else {
    showToast('Lỗi tạo dự án: ' + (data.error || ''));
  }
}

function openImportProjectModal() {
  importScriptFilename = '';
  document.getElementById('importScriptFile').value = '';
  document.getElementById('importScriptContent').value = '';
  document.getElementById('importCode').value = '';
  document.getElementById('importName').value = '';
  document.getElementById('importPreviewBox').classList.add('hidden');
  document.getElementById('importProjectModal').classList.remove('hidden');
}

function closeImportProjectModal() {
  document.getElementById('importProjectModal').classList.add('hidden');
}

function handleImportFileSelected(event) {
  const file = event.target?.files?.[0];
  if (!file) return;
  importScriptFilename = file.name;
  const reader = new FileReader();
  reader.onload = () => {
    document.getElementById('importScriptContent').value = String(reader.result || '');
    previewImportedScript();
  };
  reader.readAsText(file, 'utf-8');
}

function scheduleImportPreview() {
  clearTimeout(window.__importPreviewTimer);
  window.__importPreviewTimer = setTimeout(() => {
    if (document.getElementById('importScriptContent').value.trim().length > 20) {
      previewImportedScript();
    }
  }, 450);
}

async function previewImportedScript() {
  const content = document.getElementById('importScriptContent').value;
  if (!content.trim()) return;
  const res = await fetch('/api/projects/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, filename: importScriptFilename || undefined, previewOnly: true })
  });
  const data = await res.json();
  const box = document.getElementById('importPreviewBox');
  box.classList.remove('hidden');

  if (!data.ok || !data.preview) {
    box.innerHTML = `<div class="text-red-400">Không nhận diện được cảnh: ${escapeHtml(data.error || '')}</div>`;
    return;
  }

  const pv = data.preview;
  if (!document.getElementById('importCode').value && pv.suggestedCode) {
    document.getElementById('importCode').value = pv.suggestedCode;
  }
  if (!document.getElementById('importName').value && pv.suggestedName) {
    document.getElementById('importName').value = pv.suggestedName;
  }
  if (pv.defaultAspectRatio) document.getElementById('importRatio').value = pv.defaultAspectRatio;
  if (pv.defaultResolution) document.getElementById('importRes').value = pv.defaultResolution;

  box.innerHTML = `
    <div class="text-cyan-300 font-semibold">✅ Nhận diện định dạng: <code>${escapeHtml(pv.format)}</code> • Tìm thấy <b>${pv.totalScenes}</b> cảnh (S01 → S${String(pv.totalScenes).padStart(2, '0')})</div>
    <div class="text-[11px] text-gray-400">
      Cảnh mẫu: ${pv.scenes.slice(0, 4).map((s) => `${sceneShotTag(s.sceneNumber)} ${escapeHtml(s.title)} (${s.durationSeconds}s)`).join(' • ')}${pv.totalScenes > 4 ? ' ...' : ''}
    </div>
  `;
}

async function submitImportProject() {
  const content = document.getElementById('importScriptContent').value;
  const code = document.getElementById('importCode').value.trim() || undefined;
  const name = document.getElementById('importName').value.trim() || undefined;
  const defaultAspectRatio = document.getElementById('importRatio').value;
  const defaultResolution = document.getElementById('importRes').value;
  if (!content.trim()) return showToast('Vui lòng chọn file hoặc dán nội dung kịch bản.');

  const btn = document.getElementById('btnConfirmImport');
  btn.disabled = true;
  try {
    const res = await fetch('/api/projects/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content,
        filename: importScriptFilename || undefined,
        code,
        name,
        defaultAspectRatio,
        defaultResolution
      })
    });
    const data = await res.json();
    if (data.ok && data.project) {
      activeProjectId = data.project.id;
      closeImportProjectModal();
      showToast(`Đã import dự án "${data.project.name}" gồm ${data.project.scenes.length} cảnh!`);
      await loadProjects();
    } else {
      showToast('Lỗi import: ' + (data.error || ''));
    }
  } finally {
    btn.disabled = false;
  }
}

function openSceneModal(sceneId) {
  if (!activeProjectDetail) return;
  const existing = sceneId ? activeProjectDetail.scenes.find((s) => s.id === sceneId) : null;
  const nextNum = (activeProjectDetail.scenes || []).reduce((m, s) => Math.max(m, s.sceneNumber), 0) + 1;

  document.getElementById('sceneModalTitle').textContent = existing
    ? `✏️ Chỉnh Sửa ${sceneShotTag(existing.sceneNumber)} · ${existing.title}`
    : '➕ Thêm Cảnh Mới';
  document.getElementById('sceneEditId').value = existing?.id || '';
  document.getElementById('sceneEditNumber').value = existing?.sceneNumber || nextNum;
  document.getElementById('sceneEditTitle').value = existing?.title || `Scene ${String(nextNum).padStart(2, '0')}`;
  document.getElementById('sceneEditDuration').value = existing?.durationSeconds || activeProjectDetail.defaultDurationSeconds || 5;
  document.getElementById('sceneEditRes').value = existing?.resolution || '';
  document.getElementById('sceneEditRatio').value = existing?.aspectRatio || '';
  document.getElementById('sceneEditModel').value = existing?.model || '';
  document.getElementById('sceneEditPrompt').value = existing?.prompt || '';

  const previewBox = document.getElementById('sceneCompiledPreview');
  if (previewBox) previewBox.classList.add('hidden');

  sceneEditSelectedRefs = Array.isArray(existing?.referenceIds) ? [...existing.referenceIds] : [];
  renderSceneRefPicker();

  const contSelect = document.getElementById('sceneContinuityFrom');
  if (contSelect) {
    const candidates = (activeProjectDetail.scenes || []).filter(
      (s) => !existing || s.sceneNumber !== existing.sceneNumber
    );
    contSelect.innerHTML =
      '<option value="">Không nối frame (Dùng Thành phần / T2V)</option>' +
      candidates
        .map((s) => `<option value="${s.sceneNumber}">Nối frame cuối ${sceneShotTag(s.sceneNumber)} · ${escapeHtml(s.title)}</option>`)
        .join('');
    contSelect.value = existing?.continuityFromScene ? String(existing.continuityFromScene) : '';
  }

  document.getElementById('sceneEditModal').classList.remove('hidden');
}

function renderSceneRefPicker() {
  const picker = document.getElementById('sceneRefPicker');
  if (!picker || !activeProjectDetail) return;
  const assets = activeProjectDetail.assets || [];
  if (assets.length === 0) {
    picker.innerHTML = '<span class="text-[11px] text-gray-500">Chưa có Asset. Bấm "✨ Tự trích từ kịch bản" ở bảng Visual Bible.</span>';
    return;
  }
  picker.innerHTML = assets
    .map((a) => {
      const checked = sceneEditSelectedRefs.includes(a.id);
      return `<button type="button" onclick="toggleSceneRefAsset('${a.id}')"
        class="px-2 py-1 rounded-md text-[10px] font-semibold border transition flex items-center gap-1 ${
          checked
            ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200'
            : 'bg-[#151923] border-[#283042] text-gray-400 hover:text-gray-200'
        }">
        <span>${checked ? '☑' : '☐'}</span>
        <span>${escapeHtml(a.id)}</span>
        ${a.hasImage ? '<span class="text-emerald-400">●</span>' : ''}
      </button>`;
    })
    .join('');
}

function toggleSceneRefAsset(assetId) {
  if (sceneEditSelectedRefs.includes(assetId)) {
    sceneEditSelectedRefs = sceneEditSelectedRefs.filter((id) => id !== assetId);
  } else {
    if (sceneEditSelectedRefs.length >= 3) {
      return showToast('Google Flow chỉ cho gắn tối đa 3 ảnh Thành phần mỗi cảnh.');
    }
    sceneEditSelectedRefs.push(assetId);
  }
  renderSceneRefPicker();
}

async function previewSceneCompiledPrompt() {
  if (!activeProjectDetail) return;
  const sceneId = document.getElementById('sceneEditId').value;
  const box = document.getElementById('sceneCompiledPreview');
  if (!sceneId) {
    box.classList.remove('hidden');
    box.textContent = document.getElementById('sceneEditPrompt').value;
    return;
  }
  const mode = document.getElementById('projVisualMode')?.value || '';
  const res = await fetch(
    `/api/projects/${encodeURIComponent(activeProjectDetail.id)}/scenes/${encodeURIComponent(sceneId)}/compiled-prompt?mode=${encodeURIComponent(mode)}`
  );
  const data = await res.json();
  box.classList.remove('hidden');
  if (data.ok) {
    box.textContent = `[Chế độ: ${data.modeUsed} • ${data.originalLength} → ${data.compiledLength} ký tự]\n\n${data.prompt}`;
  } else {
    box.textContent = data.error || 'Không tạo được bản xem trước.';
  }
}

function closeSceneModal() {
  document.getElementById('sceneEditModal').classList.add('hidden');
}

async function saveSceneModal() {
  if (!activeProjectDetail) return;
  const sceneId = document.getElementById('sceneEditId').value;
  const contRaw = document.getElementById('sceneContinuityFrom')?.value || '';
  const payload = {
    sceneNumber: Number(document.getElementById('sceneEditNumber').value || 1),
    title: document.getElementById('sceneEditTitle').value.trim(),
    durationSeconds: Number(document.getElementById('sceneEditDuration').value || 5),
    resolution: document.getElementById('sceneEditRes').value || (sceneId ? null : undefined),
    aspectRatio: document.getElementById('sceneEditRatio').value || (sceneId ? null : undefined),
    model: document.getElementById('sceneEditModel').value || (sceneId ? null : undefined),
    prompt: document.getElementById('sceneEditPrompt').value.trim(),
    referenceIds: sceneEditSelectedRefs,
    continuityFromScene: contRaw ? Number(contRaw) : (sceneId ? null : undefined)
  };
  if (!payload.prompt) return showToast('Prompt cảnh không được để trống.');

  const url = sceneId
    ? `/api/projects/${encodeURIComponent(activeProjectDetail.id)}/scenes/${encodeURIComponent(sceneId)}`
    : `/api/projects/${encodeURIComponent(activeProjectDetail.id)}/scenes`;
  const res = await fetch(url, {
    method: sceneId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (data.ok) {
    closeSceneModal();
    showToast(sceneId ? 'Đã cập nhật cảnh!' : 'Đã thêm cảnh mới!');
    loadActiveProjectDetail();
  } else {
    showToast('Lỗi: ' + (data.error || ''));
  }
}

// --- Visual Bible / Project Assets ---
function toggleVisualBible(forceOpen) {
  visualBibleExpanded = typeof forceOpen === 'boolean' ? forceOpen : !visualBibleExpanded;
  localStorage.setItem('veo_visual_bible_open', String(visualBibleExpanded));
  renderVisualBible();
}

function renderVisualBible() {
  const p = activeProjectDetail;
  if (!p) return;
  const assets = p.assets || [];
  const ready = assets.filter((a) => a.hasImage).length;
  const countEl = document.getElementById('visualBibleCount');
  if (countEl) countEl.textContent = `${ready}/${assets.length} có ảnh`;

  const body = document.getElementById('visualBibleBody');
  const chev = document.getElementById('visualBibleChevron');
  if (body) body.classList.toggle('hidden', !visualBibleExpanded);
  if (chev) chev.textContent = visualBibleExpanded ? '▾' : '▸';
  if (!visualBibleExpanded) return;

  const strip = document.getElementById('visualBibleStrip');
  if (!strip) return;
  if (assets.length === 0) {
    strip.innerHTML = '<div class="text-xs text-gray-400 py-2">Chưa có Visual Bible. Bấm <b>✨ Tự trích từ kịch bản</b> để tự tách toàn bộ nhân vật & bối cảnh.</div>';
    return;
  }

  strip.innerHTML = assets.map((a) => {
    const busy = generatingAssetIds.has(a.id);
    const kindIcon = a.kind === 'location' ? '🏛️' : a.kind === 'prop' ? '🧪' : '🧑';
    return `
      <div class="w-32 shrink-0 rounded-lg bg-[#0d1118] border ${a.hasImage ? 'border-emerald-500/40' : 'border-[#252c3b]'} overflow-hidden flex flex-col">
        <div class="relative h-24 bg-[#07090e] flex items-center justify-center">
          ${a.hasImage && a.imageUrl
            ? `<img src="${a.imageUrl}" class="w-full h-full object-cover" />`
            : `<span class="text-xl opacity-45">${kindIcon}</span>`}
          <span class="glass-badge absolute top-1 left-1 px-1.5 py-0.5 rounded text-[9px] font-bold text-cyan-300">${escapeHtml(a.id)}</span>
          ${a.baseAssetId ? `<span class="glass-badge absolute top-1 right-1 px-1 py-0.5 rounded text-[9px] text-amber-300" title="Kế thừa mặt từ ${escapeHtml(a.baseAssetId)}">↳ ${escapeHtml(a.baseAssetId)}</span>` : ''}
          ${busy ? '<div class="absolute inset-0 bg-black/75 flex items-center justify-center text-[10px] text-cyan-300 font-semibold animate-pulse">Đang tạo...</div>' : ''}
        </div>
        <div class="p-1.5 space-y-1">
          <div class="text-[11px] font-medium text-gray-100 truncate" title="${escapeHtml(a.name)}">${escapeHtml(a.name)}</div>
          <div class="flex items-center gap-1 text-[10px]">
            <button onclick="triggerAssetUpload('${a.id}')" title="Upload ảnh từ máy" class="flex-1 py-0.5 rounded bg-[#1a202c] hover:bg-[#252d3d] text-gray-200">📤 Up</button>
            <button onclick="generateSingleAsset('${a.id}')" ${busy ? 'disabled' : ''} title="Tạo ảnh bằng Nano Banana trên Flow" class="flex-1 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 disabled:opacity-40">🎨 Flow</button>
            <button onclick="openAssetModal('${a.id}')" title="Sửa Asset" class="px-1.5 py-0.5 rounded bg-[#1a202c] hover:bg-[#252d3d] text-gray-300">✏️</button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

async function updateProjectVisualMode(mode) {
  if (!activeProjectDetail) return;
  const res = await fetch(`/api/projects/${encodeURIComponent(activeProjectDetail.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visualMode: mode })
  });
  const data = await res.json();
  if (data.ok) {
    showToast(`Đã chuyển chế độ Prompt sang: ${mode}`);
    loadActiveProjectDetail();
  }
}

async function autoExtractProjectAssets() {
  if (!activeProjectDetail) return;
  const res = await fetch(`/api/projects/${encodeURIComponent(activeProjectDetail.id)}/assets/auto-extract`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  const data = await res.json();
  if (data.ok) {
    toggleVisualBible(true);
    showToast(`Đã rút trích ${data.project?.assets?.length || 0} Asset nhân vật/bối cảnh và gắn referenceIds!`);
    loadActiveProjectDetail();
  } else {
    showToast('Lỗi tự trích: ' + (data.error || ''));
  }
}

function triggerAssetUpload(assetId) {
  pendingUploadAssetId = assetId;
  const input = document.getElementById('assetUploadFileInput');
  input.value = '';
  input.click();
}

function handleAssetFilePicked(ev) {
  const file = ev.target?.files?.[0];
  if (!file || !pendingUploadAssetId || !activeProjectDetail) return;
  const targetAssetId = pendingUploadAssetId;
  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = String(reader.result || '');
    const res = await fetch(
      `/api/projects/${encodeURIComponent(activeProjectDetail.id)}/assets/${encodeURIComponent(targetAssetId)}/upload`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl, filename: file.name })
      }
    );
    const data = await res.json();
    if (data.ok) {
      showToast(`Đã nạp ảnh mẫu cho ${targetAssetId}!`);
      loadActiveProjectDetail();
    } else {
      showToast('Lỗi upload ảnh: ' + (data.error || ''));
    }
  };
  reader.readAsDataURL(file);
}

async function generateSingleAsset(assetId) {
  if (!activeProjectDetail) return;
  generatingAssetIds.add(assetId);
  renderVisualBible();
  try {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(activeProjectDetail.id)}/assets/${encodeURIComponent(assetId)}/generate`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
    );
    const data = await res.json();
    if (data.ok) {
      showToast(`Đã tạo xong ảnh mẫu ${assetId}!`);
    } else {
      showToast(`Lỗi tạo ${assetId}: ${data.error || ''}`);
    }
  } finally {
    generatingAssetIds.delete(assetId);
    loadActiveProjectDetail();
  }
}

async function generateMissingAssets() {
  if (!activeProjectDetail) return;
  const missing = (activeProjectDetail.assets || []).filter((a) => !a.hasImage);
  if (missing.length === 0) return showToast('Tất cả Asset đều đã có ảnh mẫu!');

  toggleVisualBible(true);
  // IMPORTANT: generate root assets (no baseAssetId) BEFORE derived variants (P2/P3/P4 -> P1)
  const roots = missing.filter((a) => !a.baseAssetId);
  const derived = missing.filter((a) => Boolean(a.baseAssetId));
  showToast(`Bắt đầu tạo ${missing.length} ảnh mẫu trên Flow (ưu tiên ${roots.length} ảnh gốc trước)...`);

  for (const a of [...roots, ...derived]) {
    await generateSingleAsset(a.id);
  }
  showToast('Hoàn tất tạo loạt ảnh mẫu Visual Bible!');
}

function openAssetModal(assetId) {
  if (!activeProjectDetail) return;
  const existing = assetId ? (activeProjectDetail.assets || []).find((a) => a.id === assetId) : null;
  document.getElementById('assetModalTitle').textContent = existing
    ? `✏️ Sửa Asset ${existing.id}`
    : '➕ Thêm Asset Hình Ảnh';
  document.getElementById('assetEditMode').value = existing ? 'edit' : 'create';
  const idInput = document.getElementById('assetEditId');
  idInput.value = existing?.id || '';
  idInput.readOnly = Boolean(existing);
  document.getElementById('assetEditKind').value = existing?.kind || 'character';
  document.getElementById('assetEditName').value = existing?.name || '';
  document.getElementById('assetEditAnchor').value = existing?.shortAnchor || '';
  document.getElementById('assetEditPrompt').value = existing?.prompt || '';

  const baseSel = document.getElementById('assetEditBaseId');
  baseSel.innerHTML =
    '<option value="">Không kế thừa</option>' +
    (activeProjectDetail.assets || [])
      .filter((a) => !existing || a.id !== existing.id)
      .map((a) => `<option value="${a.id}">${escapeHtml(a.id)} · ${escapeHtml(a.name)}</option>`)
      .join('');
  baseSel.value = existing?.baseAssetId || '';
  document.getElementById('assetEditModal').classList.remove('hidden');
}

function closeAssetModal() {
  document.getElementById('assetEditModal').classList.add('hidden');
}

async function saveAssetModal() {
  if (!activeProjectDetail) return;
  const id = document.getElementById('assetEditId').value.trim().toUpperCase();
  if (!id) return showToast('Vui lòng nhập Mã Asset.');
  const res = await fetch(`/api/projects/${encodeURIComponent(activeProjectDetail.id)}/assets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      kind: document.getElementById('assetEditKind').value,
      name: document.getElementById('assetEditName').value.trim() || id,
      shortAnchor: document.getElementById('assetEditAnchor').value.trim(),
      baseAssetId: document.getElementById('assetEditBaseId').value || null,
      prompt: document.getElementById('assetEditPrompt').value.trim()
    })
  });
  const data = await res.json();
  if (data.ok) {
    closeAssetModal();
    toggleVisualBible(true);
    showToast(`Đã lưu Asset ${id}!`);
    loadActiveProjectDetail();
  } else {
    showToast('Lỗi: ' + (data.error || ''));
  }
}

async function deleteProjectScene(projectId, sceneId) {
  if (!confirm('Xóa cảnh này khỏi dự án?')) return;
  await fetch(`/api/projects/${encodeURIComponent(projectId)}/scenes/${encodeURIComponent(sceneId)}`, {
    method: 'DELETE'
  });
  loadActiveProjectDetail();
}

async function runSingleProjectScene(projectId, sceneId) {
  const overrideResolution = document.getElementById('projRunResOverride').value || undefined;
  const overrideModel = document.getElementById('projRunModelOverride').value || undefined;
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/scenes/${encodeURIComponent(sceneId)}/run`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overrideResolution, overrideModel, wait: false })
    }
  );
  const data = await res.json();
  if (data.ok) {
    showToast('Đã đưa cảnh vào hàng đợi tạo video!');
    loadActiveProjectDetail();
  } else {
    showToast('Lỗi chạy cảnh: ' + (data.error || ''));
  }
}

async function runActiveProject(onlyIncomplete = true) {
  if (!activeProjectDetail) return;
  const overrideResolution = document.getElementById('projRunResOverride').value || undefined;
  const overrideModel = document.getElementById('projRunModelOverride').value || undefined;
  const concurrency = Number(document.getElementById('projRunConcurrency').value || 2);

  const res = await fetch(`/api/projects/${encodeURIComponent(activeProjectDetail.id)}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      onlyIncomplete,
      overrideResolution,
      overrideModel,
      concurrency,
      wait: false
    })
  });
  const data = await res.json();
  if (data.ok) {
    showToast(`Đã đưa ${data.total} cảnh vào hàng đợi (${data.concurrencyUsed} luồng song song)!`);
    loadActiveProjectDetail();
  } else {
    showToast('Lỗi chạy dự án: ' + (data.error || ''));
  }
}

async function selectSceneTake(projectId, sceneId, takeId) {
  await fetch(`/api/projects/${encodeURIComponent(projectId)}/scenes/${encodeURIComponent(sceneId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selectedTakeId: takeId })
  });
  showToast('Đã chốt bản Take này cho cảnh!');
  loadActiveProjectDetail();
  loadLibrary();
}

async function sendProjectApprovedToStitcher() {
  if (!activeProjectDetail) return;
  await loadLibrary();
  const approvedIds = [];
  for (const scene of activeProjectDetail.scenes || []) {
    const pick = scene.selectedTakeId || (scene.takeIds && scene.takeIds[scene.takeIds.length - 1]);
    if (pick) approvedIds.push(pick);
  }
  if (approvedIds.length === 0) {
    return showToast('Dự án chưa có cảnh nào hoàn thành để đưa sang Ghép Video.');
  }
  selectedForStitch = new Set(approvedIds);
  const count = selectedForStitch.size;
  document.getElementById('selectedCount').textContent = String(count);
  document.getElementById('btnSendToStitcher').classList.toggle('hidden', count === 0);
  const badge = document.getElementById('navStitchBadge');
  badge.textContent = String(count);
  badge.classList.toggle('hidden', count === 0);
  switchView('stitcher');
  showToast(`Đã chọn ${count} cảnh theo đúng thứ tự S01..S${String(activeProjectDetail.scenes.length).padStart(2, '0')}!`);
}

function toggleStitchSelect(id, isChecked) {
  if (isChecked) selectedForStitch.add(id);
  else selectedForStitch.delete(id);

  const count = selectedForStitch.size;
  document.getElementById('selectedCount').textContent = String(count);
  document.getElementById('btnSendToStitcher').classList.toggle('hidden', count === 0);
  const badge = document.getElementById('navStitchBadge');
  badge.textContent = String(count);
  badge.classList.toggle('hidden', count === 0);
}

function renderStitchSelection() {
  const box = document.getElementById('stitchSelectedList');
  const chosen = cachedLibrary.filter((i) => selectedForStitch.has(i.id));
  if (chosen.length === 0) {
    box.innerHTML = 'Chưa chọn clip nào từ Thư viện Output. Hãy tick chọn các clip ở tab <b>Thư viện Output</b> để xem danh sách chuẩn bị ghép tại đây.';
    return;
  }
  box.innerHTML = `
    <div class="text-cyan-300 font-semibold mb-2">Đã chọn ${chosen.length} clip sẵn sàng ghép (Phase 2):</div>
    <ol class="space-y-1.5 list-decimal list-inside text-gray-200">
      ${chosen.map((c) => `<li>${escapeHtml(c.title)} <span class="text-gray-400">(${c.aspectRatio} • ${c.durationSeconds || '?'}s)</span></li>`).join('')}
    </ol>
  `;
}

async function toggleFavorite(id, favorite) {
  await fetch(`/api/library/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ favorite })
  });
  loadLibrary();
}

async function renameLibraryItem(id, currentTitle) {
  const next = await openTextInputModal({
    title: '✏️ Đổi Tên Video',
    label: 'Tiêu đề mới cho video',
    placeholder: 'Nhập tên video...',
    defaultValue: currentTitle || '',
    confirmText: 'Lưu Tên Mới',
    requireNonEmpty: true
  });
  if (!next || !next.trim()) return;
  await fetch(`/api/library/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: next.trim() })
  });
  loadLibrary();
}

async function deleteLibraryItem(id) {
  if (!confirm('Xóa video này khỏi thư viện VÀ xóa luôn file .mp4 trên ổ đĩa?')) return;
  await fetch(`/api/library/${id}?deleteFile=true`, { method: 'DELETE' });
  selectedForStitch.delete(id);
  showToast('Đã xóa video khỏi thư viện và ổ đĩa.');
  loadLibrary();
}

async function syncLibrary() {
  const res = await fetch('/api/library/sync', { method: 'POST' });
  const data = await res.json();
  showToast(`Đồng bộ xong: thêm ${data.addedUntracked || 0} file mới, dọn ${data.removedMissing || 0} mục thiếu file.`);
  loadLibrary();
}

function copyPath(p) {
  navigator.clipboard.writeText(p);
  showToast('Đã copy đường dẫn file MP4!');
}

async function showInExplorer(filePath) {
  if (window.veoDesktop?.showItemInFolder) {
    await window.veoDesktop.showItemInFolder(filePath);
  } else {
    copyPath(filePath);
  }
}

async function openOutputFolder() {
  if (window.veoDesktop?.openFolder) {
    await window.veoDesktop.openFolder();
  } else {
    const dir = document.getElementById('setOutputDir').value;
    showToast(`Thư mục Output: ${dir}`);
  }
}

async function pickOutputFolder() {
  if (!window.veoDesktop?.pickOutputFolder) {
    return showToast('Tính năng chọn thư mục trực quan khả dụng khi chạy bản Electron Desktop.');
  }
  const current = document.getElementById('setOutputDir').value;
  const picked = await window.veoDesktop.pickOutputFolder(current);
  if (picked) {
    document.getElementById('setOutputDir').value = picked;
  }
}

async function saveAppSettings() {
  const outputDir = document.getElementById('setOutputDir').value.trim();
  const defaultBrowserEngine = document.getElementById('setBrowserEngine').value;
  const minimizeToTray = document.getElementById('setMinimizeToTray').checked;
  const res = await fetch('/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outputDir, defaultBrowserEngine, minimizeToTray })
  });
  const data = await res.json();
  showToast(data.ok ? 'Đã lưu cài đặt!' : `Lỗi: ${data.error}`);
}

function renderMcpConfig() {
  const cfg = {
    mcpServers: {
      'ai-studio-veo': {
        command: 'node',
        args: [`${projectRoot}\\dist\\mcp\\index.js`]
      }
    }
  };
  document.getElementById('mcpConfigBlock').textContent = JSON.stringify(cfg, null, 2);
}

function copyMcpConfig() {
  navigator.clipboard.writeText(document.getElementById('mcpConfigBlock').textContent);
  showToast('Đã copy JSON cấu hình MCP (ai-studio-veo)!');
}

function renderUpdateStatus(info) {
  if (!info) return;
  latestUpdateInfo = info;

  const sideVer = document.getElementById('sidebarVersionBtn');
  const sideBtn = document.getElementById('btnSidebarCheckUpdate');
  const navBadge = document.getElementById('navUpdateBadge');
  const curVer = document.getElementById('updCurrentVersion');
  const curCommit = document.getElementById('updCurrentCommit');
  const latVer = document.getElementById('updLatestVersion');
  const checkedAtEl = document.getElementById('updCheckedAt');
  const statusText = document.getElementById('updStatusText');
  const notesBox = document.getElementById('updNotesBox');
  const applyBtn = document.getElementById('btnApplyUpdate');

  if (info.version) {
    if (sideVer) sideVer.textContent = `v${info.version}`;
    if (curVer) curVer.textContent = `v${info.version}`;
  }
  if (curCommit) {
    curCommit.textContent = info.commit || (info.gitAvailable ? 'local' : 'no-git');
  }
  if (checkedAtEl && info.checkedAt) {
    checkedAtEl.textContent = new Date(info.checkedAt).toLocaleTimeString('vi-VN');
  }

  if (!info.ok) {
    if (latVer) {
      latVer.textContent = 'Lỗi kết nối';
      latVer.className = 'text-sm font-bold text-amber-400 mt-0.5';
    }
    if (statusText) {
      statusText.textContent = `Không kiểm tra được cập nhật: ${info.error || 'Lỗi mạng'}`;
      statusText.className = 'text-amber-300 mt-0.5';
    }
    if (navBadge) navBadge.classList.add('hidden');
    if (applyBtn) applyBtn.classList.add('hidden');
    return;
  }

  if (latVer) {
    latVer.textContent = info.latestVersion ? `v${info.latestVersion}` : '—';
    latVer.className = info.hasUpdate
      ? 'text-sm font-bold text-amber-300 mt-0.5'
      : 'text-sm font-bold text-emerald-400 mt-0.5';
  }

  if (info.hasUpdate) {
    if (navBadge) {
      navBadge.textContent = `v${info.latestVersion}`;
      navBadge.classList.remove('hidden');
    }
    if (sideBtn) {
      sideBtn.textContent = `⬆ Có bản mới v${info.latestVersion}`;
      sideBtn.className =
        'w-full py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-semibold transition text-[11px]';
    }
    if (statusText) {
      statusText.textContent = `🎉 Có bản cập nhật mới: v${info.latestVersion} (đang dùng v${info.version}).`;
      statusText.className = 'text-amber-300 font-medium mt-0.5';
    }
    if (applyBtn) {
      applyBtn.classList.toggle('hidden', !info.gitAvailable);
    }
  } else {
    if (navBadge) navBadge.classList.add('hidden');
    if (sideBtn) {
      sideBtn.textContent = '🔄 Kiểm tra cập nhật';
      sideBtn.className =
        'w-full py-1.5 rounded-lg bg-[#161a24] hover:bg-[#202636] border border-[#2a3142] text-gray-300 transition text-[11px]';
    }
    if (statusText) {
      statusText.textContent = `✅ Bạn đang dùng phiên bản mới nhất (v${info.version}).`;
      statusText.className = 'text-emerald-400 mt-0.5';
    }
    if (applyBtn) applyBtn.classList.add('hidden');
  }

  if (notesBox) {
    if (info.releaseNotes) {
      notesBox.textContent = info.releaseNotes;
      notesBox.classList.remove('hidden');
    } else {
      notesBox.textContent = '';
      notesBox.classList.add('hidden');
    }
  }
}

async function checkAppUpdates(manual = false) {
  if (updateCheckInFlight) return;
  updateCheckInFlight = true;
  const btn = document.getElementById('btnCheckUpdates');
  const prevText = btn ? btn.textContent : '';
  if (btn && manual) {
    btn.disabled = true;
    btn.textContent = '⏳ Đang kiểm tra...';
  }
  try {
    const res = await fetch('/api/updates/check');
    const data = await res.json();
    renderUpdateStatus(data);
    if (manual) {
      if (!data.ok) {
        showToast('Không kiểm tra được cập nhật: ' + (data.error || 'Lỗi mạng'));
      } else if (data.hasUpdate) {
        showToast(`Có bản cập nhật mới v${data.latestVersion}!`);
      } else {
        showToast(`Đang ở phiên bản mới nhất (v${data.version}).`);
      }
    } else if (data.ok && data.hasUpdate) {
      showToast(`Có bản cập nhật mới v${data.latestVersion} — mở "MCP & Cài đặt" để nâng cấp.`);
    }
  } catch (err) {
    if (manual) showToast('Lỗi kiểm tra cập nhật: ' + (err?.message || err));
  } finally {
    updateCheckInFlight = false;
    if (btn && manual) {
      btn.disabled = false;
      btn.textContent = prevText || '🔍 Kiểm tra cập nhật';
    }
  }
}

function openUpdateView(runCheck = false) {
  switchView('mcp');
  if (runCheck || !latestUpdateInfo) {
    checkAppUpdates(true);
  }
}

async function applyAppUpdate() {
  const btn = document.getElementById('btnApplyUpdate');
  const relaunchBtn = document.getElementById('btnRelaunchApp');
  const statusText = document.getElementById('updStatusText');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Đang tải & build cập nhật...';
  }
  try {
    const res = await fetch('/api/updates/apply', { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showToast('Cập nhật thất bại: ' + (data.error || `HTTP ${res.status}`));
      if (statusText) {
        statusText.textContent = `Cập nhật thất bại: ${data.error || 'Không thể kéo từ GitHub'}`;
        statusText.className = 'text-red-400 mt-0.5';
      }
      return;
    }

    showToast(`Đã cập nhật lên v${data.updatedVersion}! Hãy khởi động lại app để áp dụng.`);
    if (statusText) {
      statusText.textContent = `✅ Đã cập nhật xong v${data.previousVersion} → v${data.updatedVersion}. Khởi động lại app để dùng bản mới!`;
      statusText.className = 'text-emerald-300 font-medium mt-0.5';
    }
    if (btn) btn.classList.add('hidden');
    if (relaunchBtn && window.veoDesktop?.relaunchApp) {
      relaunchBtn.classList.remove('hidden');
    }
    const navBadge = document.getElementById('navUpdateBadge');
    if (navBadge) navBadge.classList.add('hidden');
  } catch (err) {
    showToast('Lỗi cập nhật: ' + (err?.message || err));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '⚡ Cập nhật ngay (1-Click)';
    }
  }
}

async function relaunchDesktopApp() {
  if (window.veoDesktop?.relaunchApp) {
    await window.veoDesktop.relaunchApp();
  } else {
    showToast('Hãy khởi động lại máy chủ để áp dụng phiên bản mới.');
  }
}

function openReleasePage() {
  const url =
    latestUpdateInfo?.releaseUrl ||
    'https://github.com/huynhphamthanhtri/ai-studio-veo-hub/releases';
  if (window.veoDesktop?.openExternal) {
    window.veoDesktop.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

function connectUiSocket() {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  uiWs = new WebSocket(`${proto}//${window.location.host}/ws/ui`);
  const badge = document.getElementById('wsStatusBadge');

  uiWs.onopen = () => {
    badge.textContent = '● Connected';
    badge.className = 'text-emerald-400 font-medium';
  };

  uiWs.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.event === 'pool_updated') {
        updatePoolStats(msg.data);
      } else if (msg.event === 'account_updated') {
        loadAccounts();
      } else if (msg.event === 'job_updated') {
        if (activeSingleJobId && msg.data?.jobId === activeSingleJobId) {
          renderSingleJobState(msg.data);
        }
        if (activeProjectId && msg.data?.projectId === activeProjectId) {
          loadActiveProjectDetail();
        }
        refreshJobs();
      } else if (msg.event === 'library_updated') {
        loadLibrary();
      } else if (msg.event === 'project_updated') {
        loadProjects();
      }
    } catch {}
  };

  uiWs.onclose = () => {
    badge.textContent = '● Reconnecting';
    badge.className = 'text-amber-400 font-medium';
    setTimeout(connectUiSocket, 2500);
  };
}

// Init
if (window.veoDesktop?.isElectron) {
  document.getElementById('desktopModeBadge').textContent = 'Electron Desktop';
  document.getElementById('desktopModeBadge').className =
    'px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-medium';
} else {
  document.getElementById('btnPickOutputDir').classList.add('hidden');
}

loadHealthAndSettings();
loadModels();
loadAccounts();
syncDensityButtons();
loadProjects();
loadLibrary();
renderMcpConfig();
connectUiSocket();
setInterval(loadAccounts, 6000);
setTimeout(() => checkAppUpdates(false), 1200);
