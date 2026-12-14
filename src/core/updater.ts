import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_GITHUB_SLUG = 'huynhphamthanhtri/ai-studio-veo-hub';

export interface LocalVersionInfo {
  version: string;
  repositorySlug: string;
  gitAvailable: boolean;
  commit: string | null;
  branch: string | null;
}

export interface UpdateCheckResult extends LocalVersionInfo {
  ok: boolean;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseName: string | null;
  releaseNotes: string | null;
  releaseUrl: string;
  publishedAt: string | null;
  source: 'github-releases' | 'github-package' | 'offline';
  checkedAt: string;
  error?: string;
}

export interface ApplyUpdateResult {
  ok: boolean;
  previousVersion: string;
  updatedVersion: string;
  changedFiles: string[];
  ranNpmInstall: boolean;
  needsRestart: boolean;
  log: string;
}

export function stripLeadingV(version: string): string {
  return String(version || '').trim().replace(/^v/i, '');
}

/**
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (raw: string): number[] => {
    const core = stripLeadingV(raw).split('-')[0] || '0.0.0';
    return core.split('.').map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

export function parseGitHubSlug(repoUrl?: string): string {
  if (!repoUrl) return DEFAULT_GITHUB_SLUG;
  const cleaned = repoUrl.trim();
  const match = cleaned.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?\/?$/i);
  return match?.[1] || DEFAULT_GITHUB_SLUG;
}

function readPackageJson(projectRoot: string): { version?: string; repository?: { url?: string } } {
  const pkgPath = path.join(projectRoot, 'package.json');
  if (!existsSync(pkgPath)) return {};
  try {
    return JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      version?: string;
      repository?: { url?: string };
    };
  } catch {
    return {};
  }
}

async function runCommandCapture(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs = 120_000
): Promise<{ stdout: string; stderr: string }> {
  const isWinCmd = process.platform === 'win32' && command.toLowerCase() === 'npm';
  const bin = isWinCmd ? 'cmd.exe' : command;
  const finalArgs = isWinCmd ? ['/c', 'npm', ...args] : args;
  const res = await execFileAsync(bin, finalArgs, {
    cwd,
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024
  });
  return {
    stdout: String(res.stdout || '').trim(),
    stderr: String(res.stderr || '').trim()
  };
}

export async function getLocalAppVersionInfo(projectRoot: string): Promise<LocalVersionInfo> {
  const pkg = readPackageJson(projectRoot);
  const version = stripLeadingV(pkg.version || '0.0.0');
  const repositorySlug = parseGitHubSlug(pkg.repository?.url);
  const gitAvailable = existsSync(path.join(projectRoot, '.git'));

  let commit: string | null = null;
  let branch: string | null = null;

  if (gitAvailable) {
    try {
      const rev = await runCommandCapture('git', ['rev-parse', '--short', 'HEAD'], projectRoot, 4000);
      commit = rev.stdout || null;
    } catch {
      commit = null;
    }
    try {
      const br = await runCommandCapture('git', ['rev-parse', '--abbrev-ref', 'HEAD'], projectRoot, 4000);
      branch = br.stdout || null;
    } catch {
      branch = null;
    }
  }

  return {
    version,
    repositorySlug,
    gitAvailable,
    commit,
    branch
  };
}

export async function checkForUpdates(
  projectRoot: string,
  options?: {
    fetchImpl?: typeof fetch;
    apiBaseUrl?: string;
    rawBaseUrl?: string;
    timeoutMs?: number;
  }
): Promise<UpdateCheckResult> {
  const local = await getLocalAppVersionInfo(projectRoot);
  const checkedAt = new Date().toISOString();
  const releasePageUrl = `https://github.com/${local.repositorySlug}/releases`;
  const fetchFn = options?.fetchImpl || fetch;
  const timeoutMs = options?.timeoutMs ?? 6000;
  const apiBase = (options?.apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
  const rawBase = (options?.rawBaseUrl || 'https://raw.githubusercontent.com').replace(/\/+$/, '');

  const fetchJsonWithTimeout = async (url: string): Promise<{ status: number; data: unknown }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `ai-studio-veo-hub/${local.version}`
        },
        signal: controller.signal
      });
      const text = await res.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      return { status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  };

  let lastError: string | undefined;

  // 1. Primary: GitHub Releases latest API
  try {
    const releaseApiUrl = `${apiBase}/repos/${local.repositorySlug}/releases/latest`;
    const resp = await fetchJsonWithTimeout(releaseApiUrl);
    if (resp.status >= 200 && resp.status < 300 && resp.data && typeof resp.data === 'object') {
      const rel = resp.data as Record<string, unknown>;
      const tag = stripLeadingV(String(rel.tag_name || ''));
      if (tag) {
        return {
          ...local,
          ok: true,
          latestVersion: tag,
          hasUpdate: compareSemver(tag, local.version) > 0,
          releaseName: typeof rel.name === 'string' && rel.name.trim() ? rel.name.trim() : `v${tag}`,
          releaseNotes: typeof rel.body === 'string' ? rel.body.trim() : null,
          releaseUrl: typeof rel.html_url === 'string' ? rel.html_url : releasePageUrl,
          publishedAt: typeof rel.published_at === 'string' ? rel.published_at : null,
          source: 'github-releases',
          checkedAt
        };
      }
    } else if (resp.status !== 404) {
      lastError = `GitHub Releases API trả về HTTP ${resp.status}`;
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
  }

  // 2. Fallback: raw package.json on main branch
  try {
    const pkgUrl = `${rawBase}/${local.repositorySlug}/main/package.json`;
    const resp = await fetchJsonWithTimeout(pkgUrl);
    if (resp.status >= 200 && resp.status < 300 && resp.data && typeof resp.data === 'object') {
      const pkg = resp.data as Record<string, unknown>;
      const remoteVersion = stripLeadingV(String(pkg.version || ''));
      if (remoteVersion) {
        return {
          ...local,
          ok: true,
          latestVersion: remoteVersion,
          hasUpdate: compareSemver(remoteVersion, local.version) > 0,
          releaseName: `v${remoteVersion} (main)`,
          releaseNotes: null,
          releaseUrl: releasePageUrl,
          publishedAt: null,
          source: 'github-package',
          checkedAt
        };
      }
    } else {
      lastError = lastError || `GitHub raw package.json trả về HTTP ${resp.status}`;
    }
  } catch (err) {
    lastError = lastError || (err instanceof Error ? err.message : String(err));
  }

  return {
    ...local,
    ok: false,
    latestVersion: null,
    hasUpdate: false,
    releaseName: null,
    releaseNotes: null,
    releaseUrl: releasePageUrl,
    publishedAt: null,
    source: 'offline',
    checkedAt,
    error: lastError || 'Không thể kết nối GitHub để kiểm tra cập nhật.'
  };
}

export async function applyGitUpdate(projectRoot: string): Promise<ApplyUpdateResult> {
  const localBefore = await getLocalAppVersionInfo(projectRoot);
  if (!localBefore.gitAvailable) {
    throw new Error('Thư mục cài đặt không có .git. Vui lòng tải bản mới từ GitHub Releases hoặc chạy setup-and-restore.');
  }

  const logs: string[] = [];
  const headBefore = localBefore.commit || 'HEAD';

  const pullRes = await runCommandCapture('git', ['pull', '--ff-only'], projectRoot, 60_000);
  if (pullRes.stdout) logs.push(`[git pull] ${pullRes.stdout}`);
  if (pullRes.stderr) logs.push(`[git pull] ${pullRes.stderr}`);

  const headAfterRes = await runCommandCapture('git', ['rev-parse', '--short', 'HEAD'], projectRoot, 5_000);
  const headAfter = headAfterRes.stdout || headBefore;

  let changedFiles: string[] = [];
  if (headBefore !== headAfter) {
    try {
      const diffRes = await runCommandCapture(
        'git',
        ['diff', '--name-only', headBefore, headAfter],
        projectRoot,
        5_000
      );
      changedFiles = diffRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      changedFiles = [];
    }
  }

  const shouldInstallDeps =
    !existsSync(path.join(projectRoot, 'node_modules')) ||
    changedFiles.some((f) => f === 'package.json' || f === 'package-lock.json');

  if (shouldInstallDeps) {
    const installRes = await runCommandCapture('npm', ['install'], projectRoot, 180_000);
    if (installRes.stdout) logs.push(`[npm install] ${installRes.stdout}`);
  }

  const buildRes = await runCommandCapture('npm', ['run', 'build'], projectRoot, 90_000);
  if (buildRes.stdout) logs.push(`[npm run build] ${buildRes.stdout}`);

  const localAfter = await getLocalAppVersionInfo(projectRoot);

  return {
    ok: true,
    previousVersion: localBefore.version,
    updatedVersion: localAfter.version,
    changedFiles,
    ranNpmInstall: shouldInstallDeps,
    needsRestart: headBefore !== headAfter || localAfter.version !== localBefore.version,
    log: logs.join('\n')
  };
}
