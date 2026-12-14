import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const APP_DATA_DIR =
  process.env.AI_STUDIO_VEO_DATA_DIR || path.resolve(os.homedir(), '.aistudio_veo');
export const PROFILES_DIR = path.resolve(APP_DATA_DIR, 'profiles');
export const OUTPUTS_DIR = path.resolve(APP_DATA_DIR, 'outputs');
export const ACCOUNTS_FILE = path.resolve(APP_DATA_DIR, 'accounts.json');
export const JOBS_FILE = path.resolve(APP_DATA_DIR, 'jobs.json');
export const LIBRARY_FILE = path.resolve(APP_DATA_DIR, 'library.json');
export const PROJECTS_FILE = path.resolve(APP_DATA_DIR, 'projects.json');
export const SETTINGS_FILE = path.resolve(APP_DATA_DIR, 'settings.json');

export const TTS_HUB_DATA_DIR = path.resolve(os.homedir(), '.aistudio_tts');
export const TTS_HUB_PROFILES_DIR = path.resolve(TTS_HUB_DATA_DIR, 'profiles');
export const TTS_HUB_ACCOUNTS_FILE = path.resolve(TTS_HUB_DATA_DIR, 'accounts.json');
export const DONGLAO_PROFILES_DIR = path.resolve(os.homedir(), '.donglao_cutcap', 'profiles');

export const PROJECT_ROOT = path.resolve(__dirname, '../..');
export const EXTENSION_DIR = path.resolve(PROJECT_ROOT, 'extension');

export const SERVER_HOST = '127.0.0.1';
export const SERVER_PORT = Number(process.env.VEO_HUB_PORT || 48210);
export const SERVER_BASE_URL = `http://${SERVER_HOST}:${SERVER_PORT}`;

export const GOOGLE_FLOW_URL =
  process.env.GOOGLE_FLOW_URL || 'https://flow.google.com/';

/** Keep idle warm browser workers alive for 8 minutes for rapid consecutive video runs */
export const WORKER_IDLE_TTL_MS = Number(
  process.env.VEO_WORKER_IDLE_TTL_MS || 8 * 60 * 1000
);

export type ProviderId = 'google-flow' | 'gemini-web' | 'whisk' | 'ai-studio';
export type AspectRatio = '16:9' | '9:16';
export type VideoResolution = '360p' | '720p' | '1080p';
export type OutputsCount = 1 | 2 | 3 | 4;
export type FlowSubMode = 'frames' | 'ingredients';
export type VeoModelId =
  | 'auto'
  | 'omni-1.2-flash'
  | 'veo3.1-lite'
  | 'omni-1.2-quality'
  | 'veo3-fast'
  | 'veo3-quality'
  | 'veo2-fast'
  | 'veo2-quality';
export type BrowserEngine = 'chromium' | 'chrome';

export interface VeoModelInfo {
  id: VeoModelId;
  label: string;
  provider: ProviderId;
  tier: 'fast' | 'quality';
  flowLabelHints: string[];
  description: string;
}

export const VEO_MODELS: VeoModelInfo[] = [
  {
    id: 'auto',
    label: 'Auto (Ưu tiên Omni 1.2 Flash / Fast)',
    provider: 'google-flow',
    tier: 'fast',
    flowLabelHints: ['Omni 1.2 Flash', 'Veo 3.1 - Fast', 'Veo 3 - Fast', 'Fast'],
    description: 'Tự động chọn model Flash/Fast hiện hành trên Google Flow để tối ưu tốc độ & tín dụng.'
  },
  {
    id: 'omni-1.2-flash',
    label: 'Omni 1.2 Flash (Mặc định trên Flow)',
    provider: 'google-flow',
    tier: 'fast',
    flowLabelHints: ['Omni 1.2 Flash', 'Omni 1.2', 'Flash'],
    description: 'Model mặc định hiện hành trên Google Flow (hỗ trợ 360p/720p, độ dài linh hoạt).'
  },
  {
    id: 'veo3.1-lite',
    label: 'Veo 3.1 - Lite (Tiết kiệm tín dụng)',
    provider: 'google-flow',
    tier: 'fast',
    flowLabelHints: ['Veo 3.1 - Lite', 'Veo 3.1 Lite', 'Lite'],
    description: 'Model Veo 3.1 Lite gọn nhẹ, có sẵn trên Google Flow bản Free/Pro.'
  },
  {
    id: 'omni-1.2-quality',
    label: 'Omni 1.2 Quality / Pro',
    provider: 'google-flow',
    tier: 'quality',
    flowLabelHints: ['Omni 1.2 Quality', 'Omni 1.2 Pro', 'Omni 1.2', 'Quality'],
    description: 'Phiên bản chất lượng cao dòng Omni trên Google Flow.'
  },
  {
    id: 'veo3-fast',
    label: 'Veo 3 / 3.1 Fast',
    provider: 'google-flow',
    tier: 'fast',
    flowLabelHints: ['Veo 3.1 - Fast', 'Veo 3 - Fast', 'Veo 3 Fast', 'Fast'],
    description: 'Render nhanh dòng Veo 3/3.1.'
  },
  {
    id: 'veo3-quality',
    label: 'Veo 3 / 3.1 Quality',
    provider: 'google-flow',
    tier: 'quality',
    flowLabelHints: ['Veo 3.1 - Quality', 'Veo 3 - Quality', 'Veo 3 Quality', 'Quality'],
    description: 'Chất lượng điện ảnh cao nhất của Veo 3/3.1.'
  },
  {
    id: 'veo2-fast',
    label: 'Veo 2 Fast',
    provider: 'google-flow',
    tier: 'fast',
    flowLabelHints: ['Veo 2 - Fast', 'Veo 2 Fast'],
    description: 'Model Veo 2 tốc độ cao.'
  },
  {
    id: 'veo2-quality',
    label: 'Veo 2 Quality',
    provider: 'google-flow',
    tier: 'quality',
    flowLabelHints: ['Veo 2 - Quality', 'Veo 2 Quality'],
    description: 'Model Veo 2 chất lượng cao.'
  }
];

export const ASPECT_RATIOS: Array<{ id: AspectRatio; label: string; description: string }> = [
  { id: '16:9', label: '16:9 Ngang (Landscape)', description: 'YouTube, phim ngang, màn hình rộng' },
  { id: '9:16', label: '9:16 Dọc (Portrait)', description: 'TikTok, Reels, YouTube Shorts' }
];

export const VIDEO_RESOLUTIONS: Array<{ id: VideoResolution; label: string; description: string }> = [
  { id: '360p', label: '360p (Tiết kiệm tín dụng)', description: 'Nháp nhanh / kiểm tra chuyển động ít tốn tín dụng' },
  { id: '720p', label: '720p (HD chuẩn Flow)', description: 'Độ phân giải HD sắc nét trên Google Flow' },
  { id: '1080p', label: '1080p (Nếu model hỗ trợ)', description: 'Độ phân giải Full HD (tùy model khả dụng)' }
];

export const DURATION_RANGE = {
  min: 3,
  max: 10,
  default: 5,
  step: 1
};

export const OUTPUTS_COUNTS: OutputsCount[] = [1, 2, 3, 4];

export const FLOW_SUBMODES: Array<{ id: FlowSubMode; label: string }> = [
  { id: 'frames', label: 'Khung hình (Frames / T2V)' },
  { id: 'ingredients', label: 'Thành phần (Ingredients)' }
];

export interface AppSettings {
  outputDir: string;
  defaultModel: VeoModelId;
  defaultAspectRatio: AspectRatio;
  defaultResolution: VideoResolution;
  defaultDurationSeconds: number;
  defaultOutputsCount: OutputsCount;
  defaultSubMode: FlowSubMode;
  minimizeToTray: boolean;
  defaultBrowserEngine: BrowserEngine;
}

export const DEFAULT_SETTINGS: AppSettings = {
  outputDir: OUTPUTS_DIR,
  defaultModel: 'auto',
  defaultAspectRatio: '16:9',
  defaultResolution: '360p',
  defaultDurationSeconds: 8,
  defaultOutputsCount: 1,
  defaultSubMode: 'frames',
  minimizeToTray: true,
  defaultBrowserEngine: 'chromium'
};

export function normalizeAspectRatio(input?: string): AspectRatio {
  if (!input) return '16:9';
  const v = input.toLowerCase().trim();
  if (v === '9:16' || v.includes('portrait') || v.includes('vertical') || v.includes('dọc') || v.includes('doc')) {
    return '9:16';
  }
  return '16:9';
}

export function normalizeResolution(input?: string): VideoResolution {
  if (!input) return '360p';
  const v = input.toLowerCase().trim();
  if (v.includes('1080')) return '1080p';
  if (v.includes('720')) return '720p';
  return '360p';
}

export function normalizeDurationSeconds(input?: number): number {
  if (typeof input !== 'number' || !Number.isFinite(input)) return DURATION_RANGE.default;
  return Math.max(DURATION_RANGE.min, Math.min(DURATION_RANGE.max, Math.round(input)));
}

export function normalizeOutputsCount(input?: number): OutputsCount {
  const n = typeof input === 'number' && Number.isFinite(input) ? Math.round(input) : 1;
  if (n >= 4) return 4;
  if (n === 3) return 3;
  if (n === 2) return 2;
  return 1;
}

export function normalizeSubMode(input?: string): FlowSubMode {
  if (!input) return 'frames';
  const v = input.toLowerCase().trim();
  if (v.includes('ingredient') || v.includes('thành phần') || v.includes('thanh phan')) {
    return 'ingredients';
  }
  return 'frames';
}

export function normalizeVeoModel(input?: string): VeoModelId {
  if (!input) return 'auto';
  const v = input.toLowerCase().trim();
  if (v === 'auto') return 'auto';
  if (v.includes('lite')) return 'veo3.1-lite';
  if (v.includes('omni') && (v.includes('quality') || v.includes('pro'))) return 'omni-1.2-quality';
  if (v.includes('omni')) return 'omni-1.2-flash';
  if (v.includes('veo3-quality') || (v.includes('3') && v.includes('quality'))) return 'veo3-quality';
  if (v.includes('veo3-fast') || (v.includes('3') && v.includes('fast'))) return 'veo3-fast';
  if (v.includes('veo2-quality') || (v.includes('2') && v.includes('quality'))) return 'veo2-quality';
  if (v.includes('veo2-fast') || (v.includes('2') && v.includes('fast'))) return 'veo2-fast';
  if (v.includes('quality')) return 'veo3-quality';
  if (v.includes('flash') || v.includes('fast')) return 'omni-1.2-flash';
  return 'auto';
}

export function getModelInfo(modelId: VeoModelId): VeoModelInfo {
  return VEO_MODELS.find((m) => m.id === modelId) || VEO_MODELS[0];
}

export function ensureAppDirs(customOutputDir?: string): void {
  mkdirSync(APP_DATA_DIR, { recursive: true });
  mkdirSync(PROFILES_DIR, { recursive: true });
  mkdirSync(OUTPUTS_DIR, { recursive: true });
  if (customOutputDir) {
    mkdirSync(customOutputDir, { recursive: true });
  }
}

export function loadSettings(): AppSettings {
  ensureAppDirs();
  if (!existsSync(SETTINGS_FILE)) {
    saveSettings(DEFAULT_SETTINGS);
    return { ...DEFAULT_SETTINGS };
  }
  try {
    const parsed = JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8')) as Partial<AppSettings>;
    const merged: AppSettings = {
      outputDir: parsed.outputDir && typeof parsed.outputDir === 'string' ? parsed.outputDir : OUTPUTS_DIR,
      defaultModel: normalizeVeoModel(parsed.defaultModel),
      defaultAspectRatio: normalizeAspectRatio(parsed.defaultAspectRatio),
      defaultResolution: normalizeResolution(parsed.defaultResolution),
      defaultDurationSeconds: normalizeDurationSeconds(parsed.defaultDurationSeconds),
      defaultOutputsCount: normalizeOutputsCount(parsed.defaultOutputsCount),
      defaultSubMode: normalizeSubMode(parsed.defaultSubMode),
      minimizeToTray: typeof parsed.minimizeToTray === 'boolean' ? parsed.minimizeToTray : true,
      defaultBrowserEngine: parsed.defaultBrowserEngine === 'chrome' ? 'chrome' : 'chromium'
    };
    ensureAppDirs(merged.outputDir);
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  ensureAppDirs();
  let current: AppSettings = { ...DEFAULT_SETTINGS };
  if (existsSync(SETTINGS_FILE)) {
    try {
      const parsed = JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8')) as Partial<AppSettings>;
      current = {
        ...current,
        ...parsed,
        defaultModel: normalizeVeoModel(parsed.defaultModel),
        defaultAspectRatio: normalizeAspectRatio(parsed.defaultAspectRatio),
        defaultResolution: normalizeResolution(parsed.defaultResolution),
        defaultDurationSeconds: normalizeDurationSeconds(parsed.defaultDurationSeconds),
        defaultOutputsCount: normalizeOutputsCount(parsed.defaultOutputsCount),
        defaultSubMode: normalizeSubMode(parsed.defaultSubMode),
        defaultBrowserEngine: parsed.defaultBrowserEngine === 'chrome' ? 'chrome' : 'chromium'
      };
    } catch {
      // Ignore corrupt settings file
    }
  }
  const next: AppSettings = {
    outputDir: patch.outputDir ? path.resolve(patch.outputDir) : current.outputDir,
    defaultModel: patch.defaultModel ? normalizeVeoModel(patch.defaultModel) : current.defaultModel,
    defaultAspectRatio: patch.defaultAspectRatio
      ? normalizeAspectRatio(patch.defaultAspectRatio)
      : current.defaultAspectRatio,
    defaultResolution: patch.defaultResolution
      ? normalizeResolution(patch.defaultResolution)
      : current.defaultResolution,
    defaultDurationSeconds:
      typeof patch.defaultDurationSeconds === 'number'
        ? normalizeDurationSeconds(patch.defaultDurationSeconds)
        : current.defaultDurationSeconds,
    defaultOutputsCount:
      typeof patch.defaultOutputsCount === 'number'
        ? normalizeOutputsCount(patch.defaultOutputsCount)
        : current.defaultOutputsCount,
    defaultSubMode: patch.defaultSubMode ? normalizeSubMode(patch.defaultSubMode) : current.defaultSubMode,
    minimizeToTray:
      typeof patch.minimizeToTray === 'boolean' ? patch.minimizeToTray : current.minimizeToTray,
    defaultBrowserEngine:
      patch.defaultBrowserEngine === 'chrome' || patch.defaultBrowserEngine === 'chromium'
        ? patch.defaultBrowserEngine
        : current.defaultBrowserEngine
  };
  ensureAppDirs(next.outputDir);
  const tmp = `${SETTINGS_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
  renameSync(tmp, SETTINGS_FILE);
  return next;
}
