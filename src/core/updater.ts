import { execFile } from 'node:child_process';
import {
  cpSync,
  createWriteStream,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_GITHUB_SLUG = 'huynhphamthanhtri/ai-studio-veo-hub';

export interface LocalVersionInfo {
  version: string;
  repositorySlug: string;
  gitAvailable: boolean;
  canSelfUpdate: boolean;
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
  zipballUrl: string | null;
  publishedAt: string | null;
  source: 'github-releases' | 'github-package' | 'offline';
  checkedAt: string;
  error?: string;
}

export interface ApplyUpdateResult {
  ok: boolean;
  method: 'git-pull' | 'github-zip';
  previousVersion: string;
  updatedVersion: string;
  changedFiles: string[];
  ranNpmInstall: boolean;
  needsRestart: boolean;
  log: string;
}

const ZIP_PRESERVED_NAMES = new Set([
  '.git',
  'node_modules',
  'release',
  'bundled_data',
  '_staging_bundle',
  '.env'
]);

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

function readPackageJsonRaw(projectRoot: string): string {
  const pkgPath = path.join(projectRoot, 'package.json');
  if (!existsSync(pkgPath)) return '';
  try {
    return readFileSync(pkgPath, 'utf8');
  } catch {
    return '';
  }
}

function readPackageJson(projectRoot: string): { version?: string; repository?: { url?: string } } {
  const raw = readPackageJsonRaw(projectRoot);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as {
      version?: string;
      repository?: { url?: string };
    };
  } catch {
    return {};
  }
}

function readPackageLockRaw(projectRoot: string): string {
  const lockPath = path.join(projectRoot, 'package-lock.json');
  if (!existsSync(lockPath)) return '';
  try {
    return readFileSync(lockPath, 'utf8');
  } catch {
    return '';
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
    maxBuffer: 8 * 1024 * 1024
  });
  return {
    stdout: String(res.stdout || '').trim(),
    stderr: String(res.stderr || '').trim()
  };
}

export async function resolveGitBinary(): Promise<string | null> {
  const candidates = ['git'];
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      path.join(pf, 'Git', 'cmd', 'git.exe'),
      path.join(pf, 'Git', 'bin', 'git.exe'),
      path.join(pf86, 'Git', 'cmd', 'git.exe')
    );
    if (localApp) {
      candidates.push(path.join(localApp, 'Programs', 'Git', 'cmd', 'git.exe'));
    }
  }

  for (const candidate of candidates) {
    if (candidate !== 'git' && !existsSync(candidate)) continue;
    try {
      await runCommandCapture(candidate, ['--version'], os.tmpdir(), 3000);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function getLocalAppVersionInfo(projectRoot: string): Promise<LocalVersionInfo> {
  const pkg = readPackageJson(projectRoot);
  const version = stripLeadingV(pkg.version || '0.0.0');
  const repositorySlug = parseGitHubSlug(pkg.repository?.url);
  const hasGitDir = existsSync(path.join(projectRoot, '.git'));
  const gitBin = hasGitDir ? await resolveGitBinary() : null;
  const gitAvailable = Boolean(hasGitDir && gitBin);

  let commit: string | null = null;
  let branch: string | null = null;

  if (gitAvailable && gitBin) {
    try {
      const rev = await runCommandCapture(gitBin, ['rev-parse', '--short', 'HEAD'], projectRoot, 4000);
      commit = rev.stdout || null;
    } catch {
      commit = null;
    }
    try {
      const br = await runCommandCapture(gitBin, ['rev-parse', '--abbrev-ref', 'HEAD'], projectRoot, 4000);
      branch = br.stdout || null;
    } catch {
      branch = null;
    }
  }

  return {
    version,
    repositorySlug,
    gitAvailable,
    canSelfUpdate: true,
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
  const mainZipUrl = `https://github.com/${local.repositorySlug}/archive/refs/heads/main.zip`;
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
          zipballUrl: `https://github.com/${local.repositorySlug}/archive/refs/tags/v${tag}.zip`,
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
          zipballUrl: mainZipUrl,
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
    zipballUrl: null,
    publishedAt: null,
    source: 'offline',
    checkedAt,
    error: lastError || 'Không thể kết nối GitHub để kiểm tra cập nhật.'
  };
}

async function extractArchiveToDir(zipPath: string, extractDir: string): Promise<void> {
  if (process.platform === 'win32') {
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (existsSync(sysTar)) {
      await runCommandCapture(sysTar, ['-xf', zipPath, '-C', extractDir], extractDir, 60_000);
      return;
    }
    const psCmd = `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`;
    await runCommandCapture(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      extractDir,
      60_000
    );
    return;
  }
  await runCommandCapture('unzip', ['-q', '-o', zipPath, '-d', extractDir], extractDir, 60_000);
}

function overlayExtractedRepo(srcRoot: string, destRoot: string): string[] {
  const updatedPaths: string[] = [];

  const walk = (srcDir: string, dstDir: string, relPrefix: string) => {
    const entries = readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (relPrefix === '' && ZIP_PRESERVED_NAMES.has(entry.name)) {
        continue;
      }
      if (entry.name.startsWith('.env')) {
        continue;
      }
      const srcPath = path.join(srcDir, entry.name);
      const dstPath = path.join(dstDir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        cpSync(srcPath, dstPath, { recursive: true, force: true });
        updatedPaths.push(relPath);
      } else {
        cpSync(srcPath, dstPath, { force: true });
        updatedPaths.push(relPath);
      }
    }
  };

  walk(srcRoot, destRoot, '');
  return updatedPaths;
}

export async function applyZipUpdate(
  projectRoot: string,
  options?: {
    zipUrl?: string;
    fetchImpl?: typeof fetch;
    skipBuild?: boolean;
  }
): Promise<ApplyUpdateResult> {
  const localBefore = await getLocalAppVersionInfo(projectRoot);
  const pkgRawBefore = readPackageJsonRaw(projectRoot);
  const lockRawBefore = readPackageLockRaw(projectRoot);

  const checkInfo = options?.zipUrl ? null : await checkForUpdates(projectRoot, { fetchImpl: options?.fetchImpl });
  const targetUrl =
    options?.zipUrl ||
    checkInfo?.zipballUrl ||
    `https://github.com/${localBefore.repositorySlug}/archive/refs/heads/main.zip`;

  const fetchFn = options?.fetchImpl || fetch;
  const tmpWork = mkdtempSync(path.join(os.tmpdir(), 'veo-zip-upd-'));
  const zipPath = path.join(tmpWork, 'update.zip');
  const extractDir = path.join(tmpWork, 'extracted');
  const logs: string[] = [`[zip] Tải gói cập nhật từ: ${targetUrl}`];

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const resp = await fetchFn(targetUrl, {
        headers: { 'User-Agent': `ai-studio-veo-hub/${localBefore.version}` },
        signal: controller.signal
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`Tải gói cập nhật thất bại (HTTP ${resp.status}).`);
      }
      await pipeline(Readable.fromWeb(resp.body as never), createWriteStream(zipPath));
    } finally {
      clearTimeout(timer);
    }

    const { mkdirSync } = await import('node:fs');
    mkdirSync(extractDir, { recursive: true });
    await extractArchiveToDir(zipPath, extractDir);

    let payloadRoot = extractDir;
    if (!existsSync(path.join(payloadRoot, 'package.json'))) {
      const subDirs = readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
      if (subDirs.length === 1) {
        const candidate = path.join(extractDir, subDirs[0].name);
        if (existsSync(path.join(candidate, 'package.json'))) {
          payloadRoot = candidate;
        }
      }
    }

    if (!existsSync(path.join(payloadRoot, 'package.json'))) {
      throw new Error('Gói cập nhật ZIP không hợp lệ (không tìm thấy package.json).');
    }

    const changedFiles = overlayExtractedRepo(payloadRoot, projectRoot);
    logs.push(`[zip] Đã cập nhật ${changedFiles.length} mục vào thư mục cài đặt.`);

    const pkgRawAfter = readPackageJsonRaw(projectRoot);
    const lockRawAfter = readPackageLockRaw(projectRoot);
    const shouldInstallDeps =
      !options?.skipBuild &&
      (!existsSync(path.join(projectRoot, 'node_modules')) ||
        pkgRawAfter !== pkgRawBefore ||
        lockRawAfter !== lockRawBefore);

    if (shouldInstallDeps) {
      const installRes = await runCommandCapture('npm', ['install'], projectRoot, 180_000);
      if (installRes.stdout) logs.push(`[npm install] ${installRes.stdout}`);
    }

    if (!options?.skipBuild) {
      const buildRes = await runCommandCapture('npm', ['run', 'build'], projectRoot, 90_000);
      if (buildRes.stdout) logs.push(`[npm run build] ${buildRes.stdout}`);
    }

    const localAfter = await getLocalAppVersionInfo(projectRoot);
    return {
      ok: true,
      method: 'github-zip',
      previousVersion: localBefore.version,
      updatedVersion: localAfter.version,
      changedFiles,
      ranNpmInstall: shouldInstallDeps,
      needsRestart: true,
      log: logs.join('\n')
    };
  } finally {
    rmSync(tmpWork, { recursive: true, force: true });
  }
}

export async function applyGitUpdate(projectRoot: string): Promise<ApplyUpdateResult> {
  const localBefore = await getLocalAppVersionInfo(projectRoot);
  const gitBin = existsSync(path.join(projectRoot, '.git')) ? await resolveGitBinary() : null;

  if (!gitBin) {
    return applyZipUpdate(projectRoot);
  }

  const logs: string[] = [];
  const headBefore = localBefore.commit || 'HEAD';

  try {
    const pullRes = await runCommandCapture(gitBin, ['pull', '--ff-only'], projectRoot, 60_000);
    if (pullRes.stdout) logs.push(`[git pull] ${pullRes.stdout}`);
    if (pullRes.stderr) logs.push(`[git pull] ${pullRes.stderr}`);
  } catch (err) {
    logs.push(`[git pull fallback] ${err instanceof Error ? err.message : String(err)}`);
    return applyZipUpdate(projectRoot);
  }

  const headAfterRes = await runCommandCapture(gitBin, ['rev-parse', '--short', 'HEAD'], projectRoot, 5_000);
  const headAfter = headAfterRes.stdout || headBefore;

  let changedFiles: string[] = [];
  if (headBefore !== headAfter) {
    try {
      const diffRes = await runCommandCapture(
        gitBin,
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
    method: 'git-pull',
    previousVersion: localBefore.version,
    updatedVersion: localAfter.version,
    changedFiles,
    ranNpmInstall: shouldInstallDeps,
    needsRestart: headBefore !== headAfter || localAfter.version !== localBefore.version,
    log: logs.join('\n')
  };
}
