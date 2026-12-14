import crypto from 'node:crypto';
import path from 'node:path';
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import {
  LIBRARY_FILE,
  ensureAppDirs,
  loadSettings,
  type AspectRatio,
  type ProviderId,
  type VeoModelId
} from './config.js';
import { readMp4Metadata } from './videoUtils.js';

export interface VideoLibraryItem {
  id: string;
  jobId: string;
  title: string;
  prompt: string;
  provider: ProviderId;
  model: VeoModelId;
  aspectRatio: AspectRatio;
  mp4Path: string;
  filename: string;
  fileSizeBytes: number;
  durationSeconds?: number;
  width?: number;
  height?: number;
  accountId?: string;
  accountEmail?: string;
  projectId?: string;
  projectCode?: string;
  projectName?: string;
  sceneId?: string;
  sceneNumber?: number;
  sceneTitle?: string;
  takeNumber?: number;
  tags: string[];
  favorite: boolean;
  createdAt: string;
}

export interface LibraryFilter {
  search?: string;
  aspectRatio?: string;
  model?: string;
  favoriteOnly?: boolean;
  projectId?: string;
  sortBy?: 'newest' | 'scene_asc';
}

interface LibraryFileSchema {
  version: 1;
  items: VideoLibraryItem[];
}

export class LibraryStore {
  private items: VideoLibraryItem[] = [];

  constructor() {
    ensureAppDirs();
    this.load();
  }

  private load(): void {
    if (!existsSync(LIBRARY_FILE)) {
      this.items = [];
      this.save();
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(LIBRARY_FILE, 'utf-8')) as Partial<LibraryFileSchema>;
      this.items = Array.isArray(parsed.items) ? parsed.items : [];
    } catch {
      this.items = [];
    }
  }

  private save(): void {
    ensureAppDirs();
    const payload: LibraryFileSchema = {
      version: 1,
      items: this.items
    };
    const tmp = `${LIBRARY_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
    renameSync(tmp, LIBRARY_FILE);
  }

  list(filter?: LibraryFilter): VideoLibraryItem[] {
    this.load();
    let result = [...this.items];
    if (filter?.projectId && filter.projectId !== 'all') {
      if (filter.projectId === 'none') {
        result = result.filter((i) => !i.projectId);
      } else {
        result = result.filter((i) => i.projectId === filter.projectId);
      }
    }
    if (filter?.aspectRatio && filter.aspectRatio !== 'all') {
      result = result.filter((i) => i.aspectRatio === filter.aspectRatio);
    }
    if (filter?.model && filter.model !== 'all') {
      result = result.filter((i) => i.model === filter.model);
    }
    if (filter?.favoriteOnly) {
      result = result.filter((i) => i.favorite);
    }
    if (filter?.search && filter.search.trim()) {
      const q = filter.search.toLowerCase().trim();
      result = result.filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          i.prompt.toLowerCase().includes(q) ||
          i.filename.toLowerCase().includes(q) ||
          (i.projectCode && i.projectCode.toLowerCase().includes(q)) ||
          (i.projectName && i.projectName.toLowerCase().includes(q)) ||
          (i.sceneTitle && i.sceneTitle.toLowerCase().includes(q)) ||
          (typeof i.sceneNumber === 'number' &&
            `s${String(i.sceneNumber).padStart(2, '0')}`.includes(q)) ||
          i.tags.some((t) => t.toLowerCase().includes(q))
      );
    }
    if (filter?.sortBy === 'scene_asc') {
      result.sort((a, b) => {
        const hasA = typeof a.sceneNumber === 'number';
        const hasB = typeof b.sceneNumber === 'number';
        if (hasA && !hasB) return -1;
        if (!hasA && hasB) return 1;
        if (hasA && hasB && a.sceneNumber !== b.sceneNumber) {
          return (a.sceneNumber as number) - (b.sceneNumber as number);
        }
        const takeA = a.takeNumber ?? 999;
        const takeB = b.takeNumber ?? 999;
        if (takeA !== takeB) return takeA - takeB;
        return a.createdAt.localeCompare(b.createdAt);
      });
    }
    return result;
  }

  get(id: string): VideoLibraryItem | undefined {
    this.load();
    return this.items.find((i) => i.id === id);
  }

  findByFilename(filename: string): VideoLibraryItem | undefined {
    this.load();
    const safe = path.basename(filename);
    return this.items.find((i) => i.filename === safe);
  }

  add(input: Omit<VideoLibraryItem, 'id' | 'createdAt' | 'tags' | 'favorite'> & {
    id?: string;
    tags?: string[];
    favorite?: boolean;
    createdAt?: string;
  }): VideoLibraryItem {
    this.load();
    const item: VideoLibraryItem = {
      id: input.id || `vid_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      jobId: input.jobId,
      title: input.title,
      prompt: input.prompt,
      provider: input.provider,
      model: input.model,
      aspectRatio: input.aspectRatio,
      mp4Path: path.resolve(input.mp4Path),
      filename: path.basename(input.mp4Path),
      fileSizeBytes: input.fileSizeBytes,
      durationSeconds: input.durationSeconds,
      width: input.width,
      height: input.height,
      accountId: input.accountId,
      accountEmail: input.accountEmail,
      projectId: input.projectId,
      projectCode: input.projectCode,
      projectName: input.projectName,
      sceneId: input.sceneId,
      sceneNumber: input.sceneNumber,
      sceneTitle: input.sceneTitle,
      takeNumber: input.takeNumber,
      tags: Array.isArray(input.tags) ? input.tags : [],
      favorite: Boolean(input.favorite),
      createdAt: input.createdAt || new Date().toISOString()
    };

    this.items.unshift(item);
    this.save();
    return item;
  }

  update(
    id: string,
    patch: Partial<Pick<VideoLibraryItem, 'title' | 'tags' | 'favorite'>>
  ): VideoLibraryItem | null {
    this.load();
    const idx = this.items.findIndex((i) => i.id === id);
    if (idx === -1) return null;

    this.items[idx] = {
      ...this.items[idx],
      ...patch,
      id: this.items[idx].id
    };
    this.save();
    return this.items[idx];
  }

  delete(id: string, removeFile = false): boolean {
    this.load();
    const target = this.items.find((i) => i.id === id);
    if (!target) return false;

    this.items = this.items.filter((i) => i.id !== id);
    this.save();

    if (removeFile && target.mp4Path && existsSync(target.mp4Path)) {
      try {
        unlinkSync(target.mp4Path);
      } catch {
        // Ignore locked file
      }
    }
    return true;
  }

  async syncMissingFiles(scanOutputDir = true): Promise<{
    removedMissing: number;
    addedUntracked: number;
    total: number;
  }> {
    this.load();
    const beforeCount = this.items.length;
    this.items = this.items.filter((item) => item.mp4Path && existsSync(item.mp4Path));
    const removedMissing = beforeCount - this.items.length;

    let addedUntracked = 0;
    if (scanOutputDir) {
      const outputDir = loadSettings().outputDir;
      if (existsSync(outputDir)) {
        const trackedPaths = new Set(this.items.map((i) => path.resolve(i.mp4Path).toLowerCase()));
        const candidateFiles: Array<{ full: string; file: string; parentFolder?: string }> = [];

        for (const entry of readdirSync(outputDir, { withFileTypes: true })) {
          const fullEntry = path.resolve(outputDir, entry.name);
          if (entry.isFile() && entry.name.toLowerCase().endsWith('.mp4')) {
            candidateFiles.push({ full: fullEntry, file: entry.name });
          } else if (entry.isDirectory()) {
            try {
              for (const sub of readdirSync(fullEntry, { withFileTypes: true })) {
                if (sub.isFile() && sub.name.toLowerCase().endsWith('.mp4')) {
                  candidateFiles.push({
                    full: path.resolve(fullEntry, sub.name),
                    file: sub.name,
                    parentFolder: entry.name
                  });
                }
              }
            } catch {
              // Skip unreadable directory
            }
          }
        }

        for (const { full, file, parentFolder } of candidateFiles) {
          if (trackedPaths.has(full.toLowerCase())) continue;
          try {
            const st = statSync(full);
            if (!st.isFile() || st.size < 1024) continue;
            const meta = await readMp4Metadata(full);
            if (!meta.valid) continue;
            const inferredRatio: AspectRatio =
              meta.width && meta.height && meta.height > meta.width ? '9:16' : '16:9';

            const sceneMatch = file.match(/^S(\d+)_(.+?)_t(\d+)(?:_v\d+)?\.mp4$/i);
            const sceneNumber = sceneMatch ? parseInt(sceneMatch[1], 10) : undefined;
            const sceneTitle = sceneMatch ? sceneMatch[2].replace(/_/g, ' ').trim() : undefined;
            const takeNumber = sceneMatch ? parseInt(sceneMatch[3], 10) : undefined;
            const shotLabel = sceneNumber !== undefined ? `S${String(sceneNumber).padStart(2, '0')}` : '';

            this.items.unshift({
              id: `vid_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
              jobId: 'imported_disk',
              title: sceneTitle ? `${shotLabel} · ${sceneTitle} (Take ${takeNumber || 1})` : path.basename(file, '.mp4'),
              prompt: `Imported from disk: ${parentFolder ? `${parentFolder}/` : ''}${file}`,
              provider: 'google-flow',
              model: 'auto',
              aspectRatio: inferredRatio,
              mp4Path: full,
              filename: file,
              fileSizeBytes: meta.fileSizeBytes,
              durationSeconds: meta.durationSeconds,
              width: meta.width,
              height: meta.height,
              projectName: parentFolder,
              sceneNumber,
              sceneTitle,
              takeNumber,
              tags: ['imported'],
              favorite: false,
              createdAt: st.mtime.toISOString()
            });
            addedUntracked++;
          } catch {
            // Skip unreadable file
          }
        }
      }
    }

    if (removedMissing > 0 || addedUntracked > 0) {
      this.save();
    }
    return {
      removedMissing,
      addedUntracked,
      total: this.items.length
    };
  }
}
