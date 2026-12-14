import { chromium } from 'playwright';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { EXTENSION_DIR, GOOGLE_FLOW_URL, type BrowserEngine } from './config.js';

export interface SpawnBrowserOptions {
  profileDir: string;
  engine?: BrowserEngine;
  hubBaseUrl: string;
  accountId: string;
  token: string;
  mode: 'login' | 'worker';
  targetUrl?: string;
}

export class BrowserDriver {
  /**
   * Kill any zombie chrome.exe processes locking ONLY the specified profileDir.
   * Never touches user's personal Chrome or other parallel worker profiles.
   */
  static terminateChromeForProfile(profileDir: string): void {
    if (!profileDir || process.platform !== 'win32') return;
    try {
      const psScript = `
        $d = $env:AI_VEO_TARGET_DIR
        if ($d) {
          $procs = Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" | Where-Object { $_.CommandLine -like ('*' + $d + '*') }
          foreach ($p in $procs) {
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
          }
        }
      `;
      spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        env: { ...process.env, AI_VEO_TARGET_DIR: profileDir },
        stdio: 'ignore',
        timeout: 4000
      });
    } catch {
      // Best-effort cleanup
    }
  }

  /**
   * Remove stale Chromium singleton locks for a specific profile directory.
   */
  static cleanupStaleLocks(profileDir: string): void {
    if (!profileDir || !existsSync(profileDir)) return;
    this.terminateChromeForProfile(profileDir);

    const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile'];
    for (const file of lockFiles) {
      const lockPath = path.resolve(profileDir, file);
      if (existsSync(lockPath)) {
        try {
          unlinkSync(lockPath);
        } catch {
          // Ignore if actively held
        }
      }
    }

    const swDir = path.resolve(profileDir, 'Default', 'Service Worker');
    if (existsSync(swDir)) {
      try {
        rmSync(swDir, { recursive: true, force: true });
      } catch {
        // Ignore
      }
    }

    // Clear tab-restore session artifacts so old tabs never accumulate across launches
    // (Cookies, Network, Local Storage, and IndexedDB remain untouched)
    const sessionArtifacts = [
      path.resolve(profileDir, 'Default', 'Sessions'),
      path.resolve(profileDir, 'Default', 'Current Session'),
      path.resolve(profileDir, 'Default', 'Current Tabs'),
      path.resolve(profileDir, 'Default', 'Last Session'),
      path.resolve(profileDir, 'Default', 'Last Tabs')
    ];
    for (const target of sessionArtifacts) {
      if (existsSync(target)) {
        try {
          rmSync(target, { recursive: true, force: true });
        } catch {
          // Ignore
        }
      }
    }
  }

  /**
   * Override saved window placement in Chromium Preferences so interactive login
   * windows never open off-screen at (-2000, -2000).
   */
  static sanitizeWindowPlacement(
    profileDir: string,
    targetPlacement?: { left: number; top: number; right: number; bottom: number }
  ): void {
    if (!profileDir || !existsSync(profileDir)) return;

    const candidates = [
      path.resolve(profileDir, 'Default', 'Preferences'),
      path.resolve(profileDir, 'Preferences')
    ];

    for (const prefFile of candidates) {
      if (!existsSync(prefFile)) continue;
      try {
        const data = JSON.parse(readFileSync(prefFile, 'utf-8'));
        let modified = false;

        if (targetPlacement) {
          if (!data.browser) data.browser = {};
          data.browser.window_placement = {
            ...targetPlacement,
            maximized: false
          };
          if (data.browser.window_placement_popup) {
            delete data.browser.window_placement_popup;
          }
          modified = true;
        } else {
          for (const key of ['window_placement', 'window_placement_popup']) {
            const wp = data?.browser?.[key];
            if (
              wp &&
              ((typeof wp.left === 'number' && wp.left < 0) ||
                (typeof wp.top === 'number' && wp.top < 0))
            ) {
              delete data.browser[key];
              modified = true;
            }
          }
        }

        if (data?.profile?.exit_type && data.profile.exit_type !== 'Normal') {
          data.profile.exit_type = 'Normal';
          data.profile.exited_cleanly = true;
          modified = true;
        }

        if (data?.session?.restore_on_startup !== 5) {
          data.session = { ...(data.session || {}), restore_on_startup: 5 };
          modified = true;
        }

        if (modified) {
          writeFileSync(prefFile, JSON.stringify(data), 'utf-8');
        }
      } catch {
        // Ignore malformed preferences
      }
    }
  }

  /**
   * Resolve browser executable path:
   * - 'chromium': Chrome for Testing / Playwright Chromium (supports --load-extension cleanly)
   * - 'chrome': System Google Chrome (requires manual unpacked extension install once per profile)
   */
  static resolveBrowserExecutable(engine: BrowserEngine = 'chromium'): string {
    if (engine === 'chrome') {
      const chromeCandidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        path.resolve(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe')
      ];
      for (const c of chromeCandidates) {
        if (existsSync(c)) return c;
      }
    }

    try {
      const pwExec = chromium.executablePath();
      if (pwExec && existsSync(pwExec)) {
        return pwExec;
      }
    } catch {
      // Fallback scan below
    }

    const msPlaywrightDir = path.resolve(os.homedir(), 'AppData', 'Local', 'ms-playwright');
    if (existsSync(msPlaywrightDir)) {
      const dirs = readdirSync(msPlaywrightDir)
        .filter((name) => name.startsWith('chromium-'))
        .sort()
        .reverse();
      for (const dir of dirs) {
        const candidate = path.resolve(msPlaywrightDir, dir, 'chrome-win64', 'chrome.exe');
        if (existsSync(candidate)) return candidate;
        const candidate32 = path.resolve(msPlaywrightDir, dir, 'chrome-win', 'chrome.exe');
        if (existsSync(candidate32)) return candidate32;
      }
    }

    throw new Error(
      'Không tìm thấy trình duyệt Chromium (Chrome for Testing). Hãy chạy: npx playwright install chromium'
    );
  }

  /**
   * Spawn a standalone browser process (ZERO CDP attached!) with the MV3 Extension loaded
   * and an initial bootstrap URL binding this browser session to accountId + token.
   */
  static spawnProfileBrowser(options: SpawnBrowserOptions): ChildProcess {
    const {
      profileDir,
      engine = 'chromium',
      hubBaseUrl,
      accountId,
      token,
      mode,
      targetUrl = GOOGLE_FLOW_URL
    } = options;

    mkdirSync(profileDir, { recursive: true });
    this.cleanupStaleLocks(profileDir);

    const executable = this.resolveBrowserExecutable(engine);
    const args: string[] = [
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-crash-restore-bubble',
      '--disable-session-crashed-bubble',
      '--disable-infobars',
      '--disable-blink-features=AutomationControlled',
      '--lang=vi-VN,vi,en-US,en'
    ];

    if (engine === 'chromium') {
      if (!existsSync(EXTENSION_DIR)) {
        throw new Error(`Không tìm thấy thư mục Chrome Extension tại: ${EXTENSION_DIR}`);
      }
      args.push(
        `--load-extension=${EXTENSION_DIR}`,
        `--disable-extensions-except=${EXTENSION_DIR}`
      );
    }

    if (mode === 'login') {
      const width = 1260;
      const height = 820;
      const x = Math.max(0, Math.floor((1920 - width) / 2));
      const y = Math.max(0, Math.floor((1080 - height) / 2));
      this.sanitizeWindowPlacement(profileDir, {
        left: x,
        top: y,
        right: x + width,
        bottom: y + height
      });
      args.push(`--window-position=${x},${y}`, `--window-size=${width},${height}`);
    } else {
      this.sanitizeWindowPlacement(profileDir);
      args.push(
        '--window-position=-2000,-2000',
        '--window-size=1280,860',
        '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'
      );
    }

    const bootstrapUrl =
      `${hubBaseUrl}/ext-bootstrap` +
      `?accountId=${encodeURIComponent(accountId)}` +
      `&token=${encodeURIComponent(token)}` +
      `&mode=${encodeURIComponent(mode)}` +
      `&hubBaseUrl=${encodeURIComponent(hubBaseUrl)}` +
      `&target=${encodeURIComponent(targetUrl)}`;

    args.push(bootstrapUrl);

    const child = spawn(executable, args, {
      detached: false,
      stdio: 'ignore',
      windowsHide: false
    });

    return child;
  }
}
