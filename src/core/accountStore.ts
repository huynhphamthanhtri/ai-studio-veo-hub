import crypto from 'node:crypto';
import path from 'node:path';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import {
  ACCOUNTS_FILE,
  DONGLAO_PROFILES_DIR,
  PROFILES_DIR,
  TTS_HUB_ACCOUNTS_FILE,
  TTS_HUB_PROFILES_DIR,
  ensureAppDirs,
  loadSettings,
  type BrowserEngine,
  type ProviderId
} from './config.js';

export type AccountStatus =
  | 'ACTIVE'
  | 'NEED_LOGIN'
  | 'QUOTA_EXHAUSTED'
  | 'RATE_LIMITED'
  | 'REGION_BLOCKED'
  | 'DISABLED';

export interface ProviderQuotaState {
  creditsRemaining?: number;
  dailyUsed: number;
  dailyLimit?: number;
  lastCreditCost?: number;
  exhaustedUntil?: number;
  lastCheckedAt?: string;
  planTier?: string;
}

export interface GoogleAccount {
  id: string;
  label: string;
  email: string;
  profileDir: string;
  status: AccountStatus;
  browserEngine: BrowserEngine;
  quotas: Partial<Record<ProviderId, ProviderQuotaState>>;
  createdAt: string;
  lastUsedAt?: string;
  totalGenerated: number;
  failCount: number;
  lastError?: string;
  cooldownUntil?: number;
}

interface AccountsFileSchema {
  version: 2;
  accounts: GoogleAccount[];
}

export class AccountStore {
  private accounts: GoogleAccount[] = [];

  constructor() {
    ensureAppDirs();
    this.load();
  }

  private normalizeAccount(raw: Partial<GoogleAccount>): GoogleAccount {
    return {
      id: raw.id || `acc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      label: raw.label || 'Google AI Account',
      email: raw.email || 'Chưa đăng nhập',
      profileDir: raw.profileDir || '',
      status: raw.status || 'NEED_LOGIN',
      browserEngine: raw.browserEngine === 'chrome' ? 'chrome' : 'chromium',
      quotas: raw.quotas && typeof raw.quotas === 'object' ? raw.quotas : {},
      createdAt: raw.createdAt || new Date().toISOString(),
      lastUsedAt: raw.lastUsedAt,
      totalGenerated: typeof raw.totalGenerated === 'number' ? raw.totalGenerated : 0,
      failCount: typeof raw.failCount === 'number' ? raw.failCount : 0,
      lastError: raw.lastError,
      cooldownUntil: raw.cooldownUntil
    };
  }

  private load(): void {
    if (!existsSync(ACCOUNTS_FILE)) {
      this.accounts = [];
      this.save();
      return;
    }

    try {
      const raw = readFileSync(ACCOUNTS_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<AccountsFileSchema>;
      this.accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.map((acc) => this.normalizeAccount(acc))
        : [];
    } catch {
      this.accounts = [];
    }
  }

  private save(): void {
    ensureAppDirs();
    const payload: AccountsFileSchema = {
      version: 2,
      accounts: this.accounts
    };
    const tmpPath = `${ACCOUNTS_FILE}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    renameSync(tmpPath, ACCOUNTS_FILE);
  }

  list(): GoogleAccount[] {
    this.load();
    return [...this.accounts];
  }

  get(id: string): GoogleAccount | undefined {
    this.load();
    return this.accounts.find((a) => a.id === id);
  }

  getDuplicateEmailMap(): Map<string, string[]> {
    this.load();
    const map = new Map<string, string[]>();
    for (const acc of this.accounts) {
      if (!acc.email || !acc.email.includes('@')) continue;
      const key = acc.email.toLowerCase().trim();
      const arr = map.get(key) || [];
      arr.push(acc.id);
      map.set(key, arr);
    }
    return map;
  }

  getActiveAccounts(provider?: ProviderId): GoogleAccount[] {
    const now = Date.now();
    const eligible = this.list().filter((a) => {
      if (a.status !== 'ACTIVE') return false;
      if (!a.profileDir || !existsSync(a.profileDir)) return false;
      if (a.cooldownUntil && a.cooldownUntil > now) return false;
      if (provider) {
        const q = a.quotas?.[provider];
        if (q?.exhaustedUntil && q.exhaustedUntil > now) return false;
        if (typeof q?.creditsRemaining === 'number' && q.creditsRemaining <= 0) return false;
      }
      return true;
    });

    if (!provider) return eligible;

    return eligible.sort((a, b) => {
      const ca = a.quotas?.[provider]?.creditsRemaining;
      const cb = b.quotas?.[provider]?.creditsRemaining;
      if (typeof ca === 'number' && typeof cb === 'number') return cb - ca;
      if (typeof ca === 'number' && ca === 0) return 1;
      if (typeof cb === 'number' && cb === 0) return -1;
      return 0;
    });
  }

  create(label?: string, browserEngine?: BrowserEngine): GoogleAccount {
    this.load();
    const id = `acc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const profileDir = path.resolve(PROFILES_DIR, id);
    mkdirSync(profileDir, { recursive: true });
    const defaultEngine = browserEngine || loadSettings().defaultBrowserEngine;

    const account: GoogleAccount = {
      id,
      label: label?.trim() || `Google AI #${this.accounts.length + 1}`,
      email: 'Chưa đăng nhập',
      profileDir,
      status: 'NEED_LOGIN',
      browserEngine: defaultEngine,
      quotas: {},
      createdAt: new Date().toISOString(),
      totalGenerated: 0,
      failCount: 0
    };

    this.accounts.push(account);
    this.save();
    return account;
  }

  update(id: string, patch: Partial<GoogleAccount>): GoogleAccount | null {
    this.load();
    const idx = this.accounts.findIndex((a) => a.id === id);
    if (idx === -1) return null;

    this.accounts[idx] = this.normalizeAccount({
      ...this.accounts[idx],
      ...patch,
      id: this.accounts[idx].id
    });
    this.save();
    return this.accounts[idx];
  }

  updateProviderQuota(
    id: string,
    provider: ProviderId,
    patch: Partial<ProviderQuotaState>
  ): GoogleAccount | null {
    this.load();
    const idx = this.accounts.findIndex((a) => a.id === id);
    if (idx === -1) return null;

    const acc = this.accounts[idx];
    const currentQuota: ProviderQuotaState = acc.quotas?.[provider] || { dailyUsed: 0 };
    const nextQuota: ProviderQuotaState = {
      ...currentQuota,
      ...patch,
      lastCheckedAt: patch.lastCheckedAt || new Date().toISOString()
    };

    const nextQuotas = { ...(acc.quotas || {}), [provider]: nextQuota };
    const updated = this.normalizeAccount({
      ...acc,
      quotas: nextQuotas
    });
    this.accounts[idx] = updated;
    this.save();
    return updated;
  }

  markQuotaExhausted(
    id: string,
    provider: ProviderId,
    reason: string,
    cooldownMs = 60 * 60 * 1000
  ): GoogleAccount | null {
    this.load();
    const idx = this.accounts.findIndex((a) => a.id === id);
    if (idx === -1) return null;

    const acc = this.accounts[idx];
    const currentQuota: ProviderQuotaState = acc.quotas?.[provider] || { dailyUsed: 0 };
    const nextQuota: ProviderQuotaState = {
      ...currentQuota,
      exhaustedUntil: Date.now() + cooldownMs,
      lastCheckedAt: new Date().toISOString()
    };

    const nextQuotas = { ...(acc.quotas || {}), [provider]: nextQuota };
    const hasOtherProvider = Object.entries(nextQuotas).some(([pid, q]) => {
      if (pid === provider) return false;
      return !q?.exhaustedUntil || q.exhaustedUntil <= Date.now();
    });

    const updated = this.normalizeAccount({
      ...acc,
      quotas: nextQuotas,
      status: hasOtherProvider ? acc.status : 'QUOTA_EXHAUSTED',
      lastError: reason,
      cooldownUntil: Date.now() + cooldownMs
    });
    this.accounts[idx] = updated;
    this.save();
    return updated;
  }

  resetQuota(id: string, provider?: ProviderId): GoogleAccount | null {
    this.load();
    const idx = this.accounts.findIndex((a) => a.id === id);
    if (idx === -1) return null;

    const acc = this.accounts[idx];
    const nextQuotas = { ...(acc.quotas || {}) };
    if (provider) {
      if (nextQuotas[provider]) {
        nextQuotas[provider] = {
          ...nextQuotas[provider],
          exhaustedUntil: undefined,
          dailyUsed: 0
        };
      }
    } else {
      for (const key of Object.keys(nextQuotas) as ProviderId[]) {
        if (nextQuotas[key]) {
          nextQuotas[key] = {
            ...nextQuotas[key]!,
            exhaustedUntil: undefined,
            dailyUsed: 0
          };
        }
      }
    }

    const updated = this.normalizeAccount({
      ...acc,
      quotas: nextQuotas,
      status: acc.status === 'QUOTA_EXHAUSTED' || acc.status === 'RATE_LIMITED' ? 'ACTIVE' : acc.status,
      cooldownUntil: undefined,
      lastError: undefined,
      failCount: 0
    });
    this.accounts[idx] = updated;
    this.save();
    return updated;
  }

  recordSuccess(id: string, provider: ProviderId = 'google-flow', creditCost?: number): void {
    const acc = this.get(id);
    if (!acc) return;
    const prevQuota = acc.quotas?.[provider] || { dailyUsed: 0 };
    const nextQuotas = {
      ...(acc.quotas || {}),
      [provider]: {
        ...prevQuota,
        dailyUsed: (prevQuota.dailyUsed || 0) + 1,
        lastCreditCost: typeof creditCost === 'number' ? creditCost : prevQuota.lastCreditCost,
        exhaustedUntil: undefined,
        lastCheckedAt: new Date().toISOString()
      }
    };

    this.update(id, {
      status: 'ACTIVE',
      lastUsedAt: new Date().toISOString(),
      totalGenerated: (acc.totalGenerated || 0) + 1,
      failCount: 0,
      lastError: undefined,
      cooldownUntil: undefined,
      quotas: nextQuotas
    });
  }

  recordFailure(
    id: string,
    errorMessage: string,
    statusOverride?: AccountStatus,
    cooldownMs?: number
  ): void {
    const acc = this.get(id);
    if (!acc) return;
    this.update(id, {
      status: statusOverride || acc.status,
      failCount: (acc.failCount || 0) + 1,
      lastError: errorMessage,
      cooldownUntil: cooldownMs ? Date.now() + cooldownMs : acc.cooldownUntil
    });
  }

  delete(id: string, removeProfileFiles = true): boolean {
    this.load();
    const acc = this.accounts.find((a) => a.id === id);
    if (!acc) return false;

    this.accounts = this.accounts.filter((a) => a.id !== id);
    this.save();

    if (removeProfileFiles && acc.profileDir && existsSync(acc.profileDir)) {
      try {
        rmSync(acc.profileDir, { recursive: true, force: true });
      } catch {
        // Ignore if locked
      }
    }
    return true;
  }

  private readTtsMetadataByFolder(): Map<string, { email?: string; label?: string }> {
    const map = new Map<string, { email?: string; label?: string }>();
    if (!existsSync(TTS_HUB_ACCOUNTS_FILE)) return map;
    try {
      const parsed = JSON.parse(readFileSync(TTS_HUB_ACCOUNTS_FILE, 'utf-8')) as {
        accounts?: Array<{ id?: string; email?: string; label?: string; profileDir?: string }>;
      };
      for (const acc of parsed.accounts || []) {
        const folderName = acc.profileDir ? path.basename(acc.profileDir) : acc.id;
        if (folderName) {
          map.set(folderName, { email: acc.email, label: acc.label });
        }
      }
    } catch {
      // Ignore corrupt TTS metadata
    }
    return map;
  }

  private importFromDirectory(
    sourceDir: string,
    sourceTag: string,
    dirFilter: (dirName: string) => boolean,
    metaByFolder?: Map<string, { email?: string; label?: string }>
  ): { imported: GoogleAccount[]; skipped: number; sourceDir: string } {
    this.load();
    const imported: GoogleAccount[] = [];
    let skipped = 0;

    if (!existsSync(sourceDir)) {
      return { imported, skipped, sourceDir };
    }

    const entries = readdirSync(sourceDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && dirFilter(d.name)
    );

    const existingLabels = new Set(this.accounts.map((a) => a.label));
    const lockNames = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile']);
    const defaultEngine = loadSettings().defaultBrowserEngine;

    for (const entry of entries) {
      const meta = metaByFolder?.get(entry.name);
      const importLabel = `${sourceTag}: ${entry.name}`;
      if (existingLabels.has(importLabel)) {
        // Backfill email on existing imported account if it still has placeholder text
        if (meta?.email && meta.email.includes('@')) {
          const existingAcc = this.accounts.find((a) => a.label === importLabel);
          if (existingAcc && !existingAcc.email.includes('@')) {
            existingAcc.email = meta.email;
          }
        }
        skipped++;
        continue;
      }

      const srcDir = path.resolve(sourceDir, entry.name);
      const id = `imp_${entry.name}_${crypto.randomBytes(2).toString('hex')}`;
      const dstDir = path.resolve(PROFILES_DIR, id);

      try {
        cpSync(srcDir, dstDir, {
          recursive: true,
          force: true,
          filter: (src) => {
            const base = path.basename(src);
            if (lockNames.has(base)) return false;
            if (
              base === 'Cache' ||
              base === 'Code Cache' ||
              base === 'GPUCache' ||
              base === 'GrShaderCache'
            ) {
              return false;
            }
            return true;
          }
        });

        const account: GoogleAccount = {
          id,
          label: importLabel,
          email: meta?.email && meta.email.includes('@') ? meta.email : `Đã import từ ${sourceTag} (chờ kiểm tra)`,
          profileDir: dstDir,
          status: 'ACTIVE',
          browserEngine: defaultEngine,
          quotas: {},
          createdAt: new Date().toISOString(),
          totalGenerated: 0,
          failCount: 0
        };

        this.accounts.push(account);
        imported.push(account);
      } catch {
        skipped++;
      }
    }

    this.save();
    return { imported, skipped, sourceDir };
  }

  importFromTtsHub(): { imported: GoogleAccount[]; skipped: number; sourceDir: string } {
    const metaMap = this.readTtsMetadataByFolder();
    return this.importFromDirectory(
      TTS_HUB_PROFILES_DIR,
      'TTS Hub',
      (name) => name.startsWith('acc_') || name.startsWith('imp_') || name.includes('profile'),
      metaMap
    );
  }

  importFromDonglao(): { imported: GoogleAccount[]; skipped: number; sourceDir: string } {
    return this.importFromDirectory(
      DONGLAO_PROFILES_DIR,
      'DONGLAO',
      (name) => name.startsWith('session_') || name.includes('profile')
    );
  }
}
