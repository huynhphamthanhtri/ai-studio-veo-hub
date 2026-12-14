import http from 'node:http';
import path from 'node:path';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import {
  ASPECT_RATIOS,
  DURATION_RANGE,
  FLOW_SUBMODES,
  OUTPUTS_COUNTS,
  PROJECT_ROOT,
  SERVER_HOST,
  SERVER_PORT,
  VEO_MODELS,
  VIDEO_RESOLUTIONS,
  ensureAppDirs,
  loadSettings,
  saveSettings
} from '../core/config.js';
import { getProjectAssetsDir, type VisualPromptMode } from '../core/projectStore.js';
import { compileScenePrompt } from '../core/promptOptimizer.js';
import { parseProjectScript } from '../core/scriptParser.js';
import { applyGitUpdate, checkForUpdates, getLocalAppVersionInfo } from '../core/updater.js';
import { VeoWorkerPool } from '../core/veoWorkerPool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../../public');

export interface HubServerInstance {
  app: express.Express;
  httpServer: http.Server;
  pool: VeoWorkerPool;
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

const createAccountSchema = z.object({
  label: z.string().max(80).optional(),
  browserEngine: z.enum(['chromium', 'chrome']).optional(),
  openLogin: z.boolean().optional().default(true)
});

const generateVeoSchema = z.object({
  prompt: z.string().min(1, 'prompt không được để trống'),
  aspectRatio: z.string().optional(),
  model: z.string().optional(),
  resolution: z.string().optional(),
  durationSeconds: z.number().int().min(DURATION_RANGE.min).max(DURATION_RANGE.max).optional(),
  outputsCount: z.number().int().min(1).max(4).optional(),
  subMode: z.string().optional(),
  outputPath: z.string().optional(),
  accountId: z.string().optional(),
  projectId: z.string().optional(),
  sceneId: z.string().optional(),
  sceneNumber: z.number().int().min(1).max(999).optional(),
  sceneTitle: z.string().max(120).optional(),
  timeoutMs: z.number().int().min(15000).max(600000).optional(),
  wait: z.boolean().optional().default(true)
});

const batchVeoSchema = z.object({
  items: z.array(generateVeoSchema.omit({ wait: true })).min(1).max(100),
  concurrency: z.number().int().min(1).max(20).optional(),
  wait: z.boolean().optional().default(false)
});

const createSceneSchema = z.object({
  sceneNumber: z.number().int().min(1).max(999).optional(),
  shotId: z.string().max(16).optional(),
  title: z.string().max(160).optional(),
  prompt: z.string().min(1, 'prompt cảnh không được để trống'),
  durationSeconds: z.number().int().min(DURATION_RANGE.min).max(DURATION_RANGE.max).optional(),
  resolution: z.string().optional(),
  aspectRatio: z.string().optional(),
  model: z.string().optional(),
  subMode: z.string().optional(),
  editorialSeconds: z.number().optional(),
  postMusic: z.string().optional(),
  negative: z.string().optional()
});

const createProjectSchema = z.object({
  code: z.string().max(32).optional(),
  name: z.string().min(1, 'Tên dự án không được để trống').max(140),
  description: z.string().max(500).optional(),
  defaultModel: z.string().optional(),
  defaultAspectRatio: z.string().optional(),
  defaultResolution: z.string().optional(),
  defaultDurationSeconds: z.number().int().min(DURATION_RANGE.min).max(DURATION_RANGE.max).optional(),
  defaultOutputsCount: z.number().int().min(1).max(4).optional(),
  defaultSubMode: z.string().optional(),
  scenes: z.array(createSceneSchema).optional()
});

const importProjectSchema = z.object({
  content: z.string().optional(),
  filePath: z.string().optional(),
  filename: z.string().optional(),
  code: z.string().max(32).optional(),
  name: z.string().max(140).optional(),
  description: z.string().max(500).optional(),
  defaultModel: z.string().optional(),
  defaultAspectRatio: z.string().optional(),
  defaultResolution: z.string().optional(),
  defaultDurationSeconds: z.number().int().min(DURATION_RANGE.min).max(DURATION_RANGE.max).optional(),
  defaultOutputsCount: z.number().int().min(1).max(4).optional(),
  previewOnly: z.boolean().optional().default(false)
});

const runProjectSchema = z.object({
  sceneIds: z.array(z.string()).optional(),
  sceneNumbers: z.array(z.number().int().min(1)).optional(),
  onlyIncomplete: z.boolean().optional().default(true),
  overrideResolution: z.string().optional(),
  overrideModel: z.string().optional(),
  overrideOutputsCount: z.number().int().min(1).max(4).optional(),
  visualModeOverride: z.enum(['raw', 'clean_t2v', 'visual_locked']).optional(),
  concurrency: z.number().int().min(1).max(20).optional(),
  wait: z.boolean().optional().default(false)
});

const upsertAssetSchema = z.object({
  id: z.string().min(1).max(48),
  kind: z.enum(['character', 'prop', 'location']).optional().default('character'),
  name: z.string().min(1).max(120).optional(),
  prompt: z.string().max(4000).optional(),
  shortAnchor: z.string().max(300).optional(),
  baseAssetId: z.string().max(48).nullable().optional()
});

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function startHubServer(options?: {
  port?: number;
  host?: string;
}): Promise<HubServerInstance> {
  const host = options?.host || SERVER_HOST;
  const requestedPort = typeof options?.port === 'number' ? options.port : SERVER_PORT;

  ensureAppDirs(loadSettings().outputDir);

  const app = express();
  const pool = new VeoWorkerPool();

  app.post(
    '/api/internal/upload-video/:jobId',
    express.raw({ type: '*/*', limit: '250mb' }),
    (req, res) => {
      const token = String(req.query.token || '');
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const outcome = pool.handleInternalVideoUpload(req.params.jobId, token, buf);
      res.status(outcome.ok ? 200 : 400).json(outcome);
    }
  );

  app.post(
    '/api/internal/upload-image/:jobId',
    express.raw({ type: '*/*', limit: '50mb' }),
    (req, res) => {
      const token = String(req.query.token || '');
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const outcome = pool.handleInternalVideoUpload(req.params.jobId, token, buf, 1024);
      res.status(outcome.ok ? 200 : 400).json(outcome);
    }
  );

  app.use(express.json({ limit: '15mb' }));
  if (existsSync(PUBLIC_DIR)) {
    app.use(express.static(PUBLIC_DIR));
  }

  app.get('/ext-bootstrap', (req, res) => {
    const accountId = escapeHtml(String(req.query.accountId || ''));
    const mode = escapeHtml(String(req.query.mode || 'worker'));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>AI Studio Veo Hub — Extension Bootstrap</title>
  <style>
    body { background: #0e1014; color: #e5e7eb; font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .box { background: #171a21; border: 1px solid #2b313f; border-radius: 14px; padding: 28px 34px; max-width: 480px; text-align: center; }
    .accent { color: #22d3ee; font-weight: 700; }
    .muted { color: #9ca3af; font-size: 13px; margin-top: 10px; }
  </style>
</head>
<body>
  <div class="box">
    <div class="accent">AI Studio Veo Hub Bridge</div>
    <p id="bootstrap-status">Đang khởi tạo kết nối Extension cho tài khoản <code>${accountId}</code> (${mode})...</p>
    <p class="muted">Nếu trang không tự chuyển hướng sang Google Flow trong vài giây, hãy kiểm tra Extension đã được bật trong Chromium.</p>
  </div>
</body>
</html>`);
  });

  // --- Health & Metadata ---
  app.get('/api/health', async (_req, res) => {
    const versionInfo = await getLocalAppVersionInfo(PROJECT_ROOT).catch(() => ({
      version: '1.0.0',
      commit: null,
      branch: null,
      gitAvailable: false,
      repositorySlug: 'huynhphamthanhtri/ai-studio-veo-hub'
    }));
    res.json({
      ok: true,
      service: 'ai-studio-veo-hub',
      version: versionInfo.version,
      commit: versionInfo.commit,
      gitAvailable: versionInfo.gitAvailable,
      port: actualPort,
      pool: pool.getPoolStatus(),
      settings: loadSettings(),
      projectRoot: PROJECT_ROOT
    });
  });

  // --- App Updates (GitHub Release Check & 1-Click Update) ---
  app.get('/api/updates/check', async (_req, res) => {
    try {
      const result = await checkForUpdates(PROJECT_ROOT);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });

  app.post('/api/updates/apply', async (_req, res) => {
    try {
      const status = pool.getPoolStatus();
      if (status.busyWorkers > 0 || status.activeJobs > 0) {
        res.status(409).json({
          ok: false,
          error: 'Đang có tiến trình render hoạt động. Vui lòng đợi hoàn tất trước khi cập nhật.'
        });
        return;
      }
      await pool.closeAllWorkers();
      const applied = await applyGitUpdate(PROJECT_ROOT);
      res.json(applied);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });

  app.get('/api/models', (_req, res) => {
    res.json({
      models: VEO_MODELS,
      aspectRatios: ASPECT_RATIOS,
      resolutions: VIDEO_RESOLUTIONS,
      durationRange: DURATION_RANGE,
      outputsCounts: OUTPUTS_COUNTS,
      subModes: FLOW_SUBMODES,
      providers: ['google-flow']
    });
  });

  // --- Settings ---
  app.get('/api/settings', (_req, res) => {
    res.json({ ok: true, settings: loadSettings() });
  });

  app.patch('/api/settings', (req, res) => {
    try {
      const updated = saveSettings(req.body || {});
      res.json({ ok: true, settings: updated });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Accounts ---
  app.get('/api/accounts', (_req, res) => {
    const dupMap = pool.store.getDuplicateEmailMap();
    const accounts = pool.store.list().map((acc) => {
      const key = acc.email?.toLowerCase().trim();
      const dupIds = key && key.includes('@') ? dupMap.get(key) || [] : [];
      return {
        ...acc,
        isDuplicateEmail: dupIds.length > 1,
        runtime: pool.getAccountRuntimeState(acc.id)
      };
    });
    res.json({ accounts, pool: pool.getPoolStatus() });
  });

  app.post('/api/accounts', async (req, res) => {
    try {
      const parsed = createAccountSchema.parse(req.body || {});
      const acc = pool.store.create(parsed.label, parsed.browserEngine);
      if (parsed.openLogin) {
        pool.startInteractiveLogin(acc.id).catch((err) => {
          console.error('[Server] Lỗi mở trình duyệt đăng nhập:', err);
        });
      }
      res.status(201).json({ ok: true, account: acc });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/accounts/check-all', async (_req, res) => {
    try {
      const summary = await pool.checkAllAccountsHealth(2);
      res.json({ ok: true, ...summary });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/accounts/:id/login', async (req, res) => {
    try {
      const acc = await pool.startInteractiveLogin(req.params.id);
      res.json({ ok: true, account: acc });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/accounts/:id/check', async (req, res) => {
    try {
      const result = await pool.checkAccountHealth(req.params.id);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/accounts/:id/inspect', async (req, res) => {
    try {
      const openSettings = req.body?.openSettings !== false;
      const clickLatestVideo = Boolean(req.body?.clickLatestVideo);
      const probeVisualModes = Boolean(req.body?.probeVisualModes);
      const inspection = await pool.inspectAccountPage(
        req.params.id,
        openSettings,
        clickLatestVideo,
        probeVisualModes
      );
      res.json({ ok: true, inspection });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/accounts/:id/reset-quota', (req, res) => {
    const updated = pool.store.resetQuota(req.params.id);
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy tài khoản' });
      return;
    }
    res.json({ ok: true, account: updated });
  });

  app.patch('/api/accounts/:id', (req, res) => {
    const { label, status, browserEngine } = req.body || {};
    const patch: Record<string, unknown> = {};
    if (typeof label === 'string' && label.trim()) patch.label = label.trim();
    if (typeof status === 'string') patch.status = status;
    if (browserEngine === 'chromium' || browserEngine === 'chrome') patch.browserEngine = browserEngine;
    const updated = pool.store.update(req.params.id, patch);
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy tài khoản' });
      return;
    }
    res.json({ ok: true, account: updated });
  });

  app.delete('/api/accounts/:id', async (req, res) => {
    try {
      await pool.closeWorker(req.params.id);
      const deleted = pool.store.delete(req.params.id, true);
      if (!deleted) {
        res.status(404).json({ ok: false, error: 'Không tìm thấy tài khoản' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/accounts/import-tts', (_req, res) => {
    const result = pool.store.importFromTtsHub();
    res.json({ ok: true, ...result });
  });

  app.post('/api/accounts/import-donglao', (_req, res) => {
    const result = pool.store.importFromDonglao();
    res.json({ ok: true, ...result });
  });

  app.post('/api/workers/close-all', async (_req, res) => {
    await pool.closeAllWorkers();
    res.json({ ok: true, pool: pool.getPoolStatus() });
  });

  // --- Veo Generation & Jobs ---
  app.post('/api/veo/generate', async (req, res) => {
    try {
      const parsed = generateVeoSchema.parse(req.body);
      if (!parsed.wait) {
        const job = pool.submitJob(parsed);
        res.status(202).json({ ok: true, accepted: true, job });
        return;
      }

      const result = await pool.generate(parsed);
      const videoUrl = result.libraryItemId
        ? `/api/video/${encodeURIComponent(result.libraryItemId)}`
        : result.filename
          ? `/api/video/${encodeURIComponent(result.filename)}`
          : undefined;
      res.status(result.success ? 200 : 500).json({ ...result, videoUrl });
    } catch (err) {
      res.status(400).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/veo/batch', async (req, res) => {
    try {
      const parsed = batchVeoSchema.parse(req.body);
      const batch = await pool.submitBatch(parsed.items, {
        concurrency: parsed.concurrency,
        wait: parsed.wait
      });
      res.status(parsed.wait ? 200 : 202).json({ ok: true, ...batch });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/jobs', (req, res) => {
    const limit = Math.min(200, Number(req.query.limit || 50));
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId : undefined;
    const jobs = pool.getJobs(limit, batchId).map((j) => ({
      ...j,
      videoUrl: j.libraryItemId
        ? `/api/video/${encodeURIComponent(j.libraryItemId)}`
        : j.filename
          ? `/api/video/${encodeURIComponent(j.filename)}`
          : undefined
    }));
    res.json({ jobs, pool: pool.getPoolStatus() });
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = pool.getJob(req.params.id);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy job' });
      return;
    }
    const videoUrl = job.libraryItemId
      ? `/api/video/${encodeURIComponent(job.libraryItemId)}`
      : job.filename
        ? `/api/video/${encodeURIComponent(job.filename)}`
        : undefined;
    res.json({ ok: true, job: { ...job, videoUrl } });
  });

  app.post('/api/jobs/:id/cancel', async (req, res) => {
    const cancelled = await pool.cancelJob(req.params.id);
    if (!cancelled) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy job' });
      return;
    }
    res.json({ ok: true, job: cancelled });
  });

  app.delete('/api/jobs', (req, res) => {
    const scope = req.query.scope === 'all' ? 'all' : 'failed';
    const summary = pool.clearFinishedJobs(scope);
    res.json({ ok: true, ...summary });
  });

  // --- Projects & Numbered Scenes ---
  const enrichProject = (project: ReturnType<typeof pool.projects.get>) => {
    if (!project) return null;
    const summary = pool.projects.getSummary(project);
    const allLib = pool.library.list();
    const libMap = new Map(allLib.map((i) => [i.id, i]));

    const enrichedScenes = project.scenes.map((scene) => {
      const takes = scene.takeIds
        .map((id) => libMap.get(id))
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .map((item) => ({
          ...item,
          videoUrl: `/api/video/${encodeURIComponent(item.id)}`,
          isSelected: scene.selectedTakeId === item.id
        }));

      const activeJob = scene.activeJobId ? pool.getJob(scene.activeJobId) : undefined;
      return {
        ...scene,
        takes,
        activeJob
      };
    });

    const enrichedAssets = (project.assets || []).map((a) => {
      const hasImage = Boolean(a.imagePath && existsSync(a.imagePath));
      return {
        ...a,
        hasImage,
        imageUrl: hasImage
          ? `/api/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(a.id)}/image?v=${encodeURIComponent(a.updatedAt || '')}`
          : undefined
      };
    });

    return {
      ...project,
      assets: enrichedAssets,
      scenes: enrichedScenes,
      summary
    };
  };

  app.get('/api/projects', (_req, res) => {
    const projects = pool.projects.list().map((p) => ({
      ...p,
      summary: pool.projects.getSummary(p)
    }));
    res.json({ ok: true, projects });
  });

  app.post('/api/projects/import', (req, res) => {
    try {
      const parsed = importProjectSchema.parse(req.body || {});
      let rawContent = parsed.content || '';
      let sourceName = parsed.filename;

      if (!rawContent && parsed.filePath) {
        const targetPath = path.resolve(parsed.filePath);
        if (!existsSync(targetPath)) {
          res.status(404).json({ ok: false, error: `Không tìm thấy file: ${targetPath}` });
          return;
        }
        rawContent = readFileSync(targetPath, 'utf-8');
        sourceName = sourceName || path.basename(targetPath);
      }

      if (!rawContent.trim()) {
        res.status(400).json({ ok: false, error: 'Nội dung kịch bản trống (cần content hoặc filePath).' });
        return;
      }

      const script = parseProjectScript(rawContent, sourceName);
      if (script.scenes.length === 0) {
        res.status(400).json({
          ok: false,
          error: 'Không tìm thấy cảnh hợp lệ nào trong tài liệu.',
          warnings: script.warnings
        });
        return;
      }

      const code = parsed.code?.trim() || script.suggestedCode || 'PRJ';
      const name = parsed.name?.trim() || script.suggestedName || code;

      if (parsed.previewOnly) {
        res.json({
          ok: true,
          preview: {
            format: script.format,
            suggestedCode: code,
            suggestedName: name,
            defaultAspectRatio: script.defaultAspectRatio,
            defaultResolution: script.defaultResolution,
            defaultModel: script.defaultModel,
            totalScenes: script.scenes.length,
            scenes: script.scenes,
            warnings: script.warnings
          }
        });
        return;
      }

      const project = pool.projects.create({
        code,
        name,
        description: parsed.description,
        sourceFormat: script.format,
        assets: script.assets,
        defaultModel: parsed.defaultModel || script.defaultModel,
        defaultAspectRatio: parsed.defaultAspectRatio || script.defaultAspectRatio,
        defaultResolution: parsed.defaultResolution || script.defaultResolution,
        defaultDurationSeconds: parsed.defaultDurationSeconds,
        defaultOutputsCount: parsed.defaultOutputsCount,
        scenes: script.scenes
      });

      pool.emit('project_updated', { projectId: project.id });
      res.status(201).json({
        ok: true,
        project: enrichProject(project),
        warnings: script.warnings
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id', (req, res) => {
    const project = pool.projects.get(req.params.id);
    if (!project) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy dự án' });
      return;
    }
    res.json({ ok: true, project: enrichProject(project) });
  });

  app.post('/api/projects', (req, res) => {
    try {
      const parsed = createProjectSchema.parse(req.body || {});
      const project = pool.projects.create(parsed);
      pool.emit('project_updated', { projectId: project.id });
      res.status(201).json({ ok: true, project: enrichProject(project) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/projects/:id', (req, res) => {
    const updated = pool.projects.update(req.params.id, req.body || {});
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy dự án' });
      return;
    }
    pool.emit('project_updated', { projectId: updated.id });
    res.json({ ok: true, project: enrichProject(updated) });
  });

  app.delete('/api/projects/:id', (req, res) => {
    const deleteFiles = req.query.deleteFiles === 'true';
    const ok = pool.projects.delete(req.params.id, deleteFiles);
    if (!ok) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy dự án' });
      return;
    }
    pool.emit('project_updated', { projectId: req.params.id, deleted: true });
    res.json({ ok: true });
  });

  app.post('/api/projects/:id/scenes', (req, res) => {
    try {
      const parsed = createSceneSchema.parse(req.body || {});
      const scene = pool.projects.addScene(req.params.id, parsed);
      if (!scene) {
        res.status(404).json({ ok: false, error: 'Không tìm thấy dự án' });
        return;
      }
      pool.emit('project_updated', { projectId: req.params.id, sceneId: scene.id });
      res.status(201).json({ ok: true, scene });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/projects/:id/scenes/:sceneId', (req, res) => {
    const updated = pool.projects.updateScene(req.params.id, req.params.sceneId, req.body || {});
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy dự án hoặc cảnh' });
      return;
    }
    pool.emit('project_updated', { projectId: req.params.id, sceneId: updated.id });
    res.json({ ok: true, scene: updated });
  });

  app.delete('/api/projects/:id/scenes/:sceneId', (req, res) => {
    const ok = pool.projects.deleteScene(req.params.id, req.params.sceneId);
    if (!ok) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy dự án hoặc cảnh' });
      return;
    }
    pool.emit('project_updated', { projectId: req.params.id });
    res.json({ ok: true });
  });

  app.post('/api/projects/:id/run', async (req, res) => {
    try {
      const parsed = runProjectSchema.parse(req.body || {});
      const batch = await pool.runProjectScenes(req.params.id, parsed);
      res.status(parsed.wait ? 200 : 202).json({ ok: true, ...batch });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/scenes/:sceneId/run', async (req, res) => {
    try {
      const project = pool.projects.get(req.params.id);
      if (!project) {
        res.status(404).json({ ok: false, error: 'Không tìm thấy dự án' });
        return;
      }
      const scene = pool.projects.findScene(project.id, req.params.sceneId);
      if (!scene) {
        res.status(404).json({ ok: false, error: 'Không tìm thấy cảnh' });
        return;
      }

      const body = req.body || {};
      const requestPayload = {
        prompt: scene.prompt,
        projectId: project.id,
        sceneId: scene.id,
        sceneNumber: scene.sceneNumber,
        sceneTitle: scene.title,
        aspectRatio: body.aspectRatio || scene.aspectRatio || project.defaultAspectRatio,
        model: body.overrideModel || body.model || scene.model || project.defaultModel,
        resolution: body.overrideResolution || body.resolution || scene.resolution || project.defaultResolution,
        durationSeconds: body.durationSeconds || scene.durationSeconds || project.defaultDurationSeconds,
        outputsCount: body.overrideOutputsCount || body.outputsCount || project.defaultOutputsCount,
        subMode: scene.subMode || project.defaultSubMode,
        accountId: typeof body.accountId === 'string' && body.accountId ? body.accountId : undefined
      };

      if (body.wait === true) {
        const result = await pool.generate(requestPayload);
        res.status(result.success ? 200 : 500).json({ ok: result.success, result });
        return;
      }

      const job = pool.submitJob(requestPayload);
      res.status(202).json({ ok: true, accepted: true, job });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/scenes/:sceneId/compiled-prompt', (req, res) => {
    const project = pool.projects.get(req.params.id);
    if (!project) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy dự án' });
      return;
    }
    const scene = pool.projects.findScene(project.id, req.params.sceneId);
    if (!scene) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy cảnh' });
      return;
    }
    const modeOverride = req.query.mode as VisualPromptMode | undefined;
    const hasRefImages = (scene.referenceIds || []).some((id) => {
      const a = project.assets.find((x) => x.id === id);
      return Boolean(a?.imagePath && existsSync(a.imagePath));
    });
    const hasStartFrame = typeof scene.continuityFromScene === 'number';
    const compiled = compileScenePrompt({
      scene,
      project,
      hasReferenceImages: hasRefImages,
      hasStartFrame,
      modeOverride
    });
    res.json({ ok: true, ...compiled, hasReferenceImages: hasRefImages, hasStartFrame });
  });

  // --- Project Visual Bible / Assets ---
  app.get('/api/projects/:id/assets', (req, res) => {
    const project = pool.projects.get(req.params.id);
    if (!project) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy dự án' });
      return;
    }
    const enriched = enrichProject(project);
    res.json({ ok: true, assets: enriched?.assets || [], assetsDir: getProjectAssetsDir(project) });
  });

  app.post('/api/projects/:id/assets/auto-extract', (req, res) => {
    try {
      let fallbackParsed: { scenes?: ReturnType<typeof parseProjectScript>['scenes']; assets?: ReturnType<typeof parseProjectScript>['assets'] } | undefined;
      if (typeof req.body?.filePath === 'string' && req.body.filePath.trim()) {
        const target = path.resolve(req.body.filePath);
        if (!existsSync(target)) {
          res.status(404).json({ ok: false, error: `Không tìm thấy file: ${target}` });
          return;
        }
        const parsed = parseProjectScript(readFileSync(target, 'utf-8'), path.basename(target));
        fallbackParsed = { scenes: parsed.scenes, assets: parsed.assets };
      } else if (typeof req.body?.content === 'string' && req.body.content.trim()) {
        const parsed = parseProjectScript(req.body.content);
        fallbackParsed = { scenes: parsed.scenes, assets: parsed.assets };
      }

      const updated = pool.projects.autoExtractAssetsFromScenes(req.params.id, fallbackParsed);
      if (!updated) {
        res.status(404).json({ ok: false, error: 'Không tìm thấy dự án' });
        return;
      }
      pool.emit('project_updated', { projectId: updated.id });
      res.json({ ok: true, project: enrichProject(updated) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/assets', (req, res) => {
    try {
      const parsed = upsertAssetSchema.parse(req.body || {});
      const asset = pool.projects.upsertAsset(req.params.id, parsed);
      if (!asset) {
        res.status(404).json({ ok: false, error: 'Không tìm thấy dự án hoặc ID không hợp lệ' });
        return;
      }
      pool.emit('project_updated', { projectId: req.params.id, assetId: asset.id });
      res.status(201).json({ ok: true, asset });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/projects/:id/assets/:assetId', (req, res) => {
    const asset = pool.projects.upsertAsset(req.params.id, {
      ...(req.body || {}),
      id: req.params.assetId
    });
    if (!asset) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy dự án hoặc Asset' });
      return;
    }
    pool.emit('project_updated', { projectId: req.params.id, assetId: asset.id });
    res.json({ ok: true, asset });
  });

  app.delete('/api/projects/:id/assets/:assetId', (req, res) => {
    const ok = pool.projects.deleteAsset(req.params.id, req.params.assetId);
    if (!ok) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy dự án hoặc Asset' });
      return;
    }
    pool.emit('project_updated', { projectId: req.params.id });
    res.json({ ok: true });
  });

  app.post('/api/projects/:id/assets/:assetId/upload', (req, res) => {
    try {
      const project = pool.projects.get(req.params.id);
      if (!project) {
        res.status(404).json({ ok: false, error: 'Không tìm thấy dự án' });
        return;
      }
      const asset = project.assets.find((a) => a.id === req.params.assetId);
      if (!asset) {
        res.status(404).json({ ok: false, error: `Không tìm thấy Asset: ${req.params.assetId}` });
        return;
      }

      const body = req.body || {};
      let buf: Buffer | null = null;
      let ext = '.png';

      if (typeof body.localFilePath === 'string' && body.localFilePath.trim()) {
        const srcPath = path.resolve(body.localFilePath.trim());
        if (!existsSync(srcPath)) {
          res.status(404).json({ ok: false, error: `Không tìm thấy file ảnh: ${srcPath}` });
          return;
        }
        buf = readFileSync(srcPath);
        const srcExt = path.extname(srcPath).toLowerCase();
        if (srcExt === '.jpg' || srcExt === '.jpeg' || srcExt === '.webp' || srcExt === '.png') {
          ext = srcExt;
        }
      } else if (typeof body.dataUrl === 'string' && body.dataUrl.includes('base64,')) {
        const header = body.dataUrl.slice(0, body.dataUrl.indexOf('base64,')).toLowerCase();
        if (header.includes('jpeg') || header.includes('jpg')) ext = '.jpg';
        else if (header.includes('webp')) ext = '.webp';
        buf = Buffer.from(body.dataUrl.slice(body.dataUrl.indexOf('base64,') + 7), 'base64');
      } else if (typeof body.base64 === 'string' && body.base64.trim()) {
        buf = Buffer.from(body.base64.trim(), 'base64');
      }

      if (!buf || buf.length < 256) {
        res.status(400).json({ ok: false, error: 'Dữ liệu ảnh không hợp lệ hoặc quá nhỏ.' });
        return;
      }

      const assetsDir = getProjectAssetsDir(project);
      mkdirSync(assetsDir, { recursive: true });
      const destPath = path.resolve(assetsDir, `${asset.id}${ext}`);
      writeFileSync(destPath, buf);
      const updatedAsset = pool.projects.setAssetImage(project.id, asset.id, destPath);
      pool.emit('project_updated', { projectId: project.id, assetId: asset.id });

      res.json({
        ok: true,
        asset: updatedAsset,
        imagePath: destPath,
        imageUrl: `/api/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(asset.id)}/image?v=${Date.now()}`
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/assets/:assetId/generate', async (req, res) => {
    try {
      const { accountId, aspectRatio, timeoutMs } = req.body || {};
      const result = await pool.generateAssetImage(req.params.id, req.params.assetId, {
        accountId: typeof accountId === 'string' && accountId ? accountId : undefined,
        aspectRatio: aspectRatio === '1:1' || aspectRatio === '9:16' || aspectRatio === '16:9' ? aspectRatio : undefined,
        timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : undefined
      });
      res.json({
        ...result,
        imageUrl: `/api/projects/${encodeURIComponent(req.params.id)}/assets/${encodeURIComponent(req.params.assetId)}/image?v=${Date.now()}`
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/assets/:assetId/image', (req, res) => {
    const project = pool.projects.get(req.params.id);
    if (!project) {
      res.status(404).send('Project not found');
      return;
    }

    const safeId = path.basename(req.params.assetId);
    const asset = project.assets.find((a) => a.id === safeId);
    let imgPath = asset?.imagePath;

    if (!imgPath || !existsSync(imgPath)) {
      // Also allow internal temporary Start-Frame images (_start_S20.png) in project's assets dir
      const fallbackCandidate = path.resolve(getProjectAssetsDir(project), `${safeId}.png`);
      if (existsSync(fallbackCandidate)) imgPath = fallbackCandidate;
    }

    if (!imgPath || !existsSync(imgPath)) {
      res.status(404).send('Asset image not found');
      return;
    }

    const ext = path.extname(imgPath).toLowerCase();
    const mime =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
          ? 'image/webp'
          : 'image/png';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'no-store');
    createReadStream(imgPath).pipe(res);
  });

  // --- Output Library ---
  app.get('/api/library', (req, res) => {
    const sortBy = req.query.sortBy === 'scene_asc' ? 'scene_asc' : 'newest';
    const items = pool.library
      .list({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        aspectRatio: typeof req.query.aspectRatio === 'string' ? req.query.aspectRatio : undefined,
        model: typeof req.query.model === 'string' ? req.query.model : undefined,
        projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
        favoriteOnly: req.query.favoriteOnly === 'true',
        sortBy
      })
      .map((item) => ({
        ...item,
        videoUrl: `/api/video/${encodeURIComponent(item.id)}`
      }));
    res.json({ items });
  });

  app.patch('/api/library/:id', (req, res) => {
    const { title, tags, favorite } = req.body || {};
    const patch: { title?: string; tags?: string[]; favorite?: boolean } = {};
    if (typeof title === 'string' && title.trim()) patch.title = title.trim();
    if (Array.isArray(tags)) patch.tags = tags.map((t) => String(t));
    if (typeof favorite === 'boolean') patch.favorite = favorite;

    const updated = pool.library.update(req.params.id, patch);
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy video trong thư viện' });
      return;
    }
    res.json({ ok: true, item: { ...updated, videoUrl: `/api/video/${encodeURIComponent(updated.id)}` } });
  });

  app.delete('/api/library/:id', (req, res) => {
    const deleteFile = req.query.deleteFile === 'true';
    const ok = pool.library.delete(req.params.id, deleteFile);
    if (!ok) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy video trong thư viện' });
      return;
    }
    const affectedProjects = pool.projects.removeTakeReference(req.params.id);
    for (const pid of affectedProjects) {
      pool.emit('project_updated', { projectId: pid });
    }
    res.json({ ok: true });
  });

  app.post('/api/library/sync', async (_req, res) => {
    const summary = await pool.library.syncMissingFiles(true);
    res.json({ ok: true, ...summary });
  });

  // --- MP4 Streaming with HTTP Range Support ---
  app.get('/api/video/:idOrFilename', (req, res) => {
    const key = req.params.idOrFilename;
    const byId = pool.library.get(key);
    const byName = byId || pool.library.findByFilename(key);
    let filePath = byName?.mp4Path;

    if (!filePath) {
      const safeName = path.basename(key);
      const candidate = path.resolve(loadSettings().outputDir, safeName);
      if (existsSync(candidate)) filePath = candidate;
    }

    if (!filePath || !existsSync(filePath)) {
      res.status(404).send('Video file not found');
      return;
    }

    const fileStat = statSync(filePath);
    const fileSize = fileStat.size;
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      if (Number.isNaN(start) || start >= fileSize || end >= fileSize || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': 'video/mp4'
      });
      createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes'
      });
      createReadStream(filePath).pipe(res);
    }
  });

  // --- HTTP + WebSocket Server ---
  const httpServer = http.createServer(app);
  pool.bridge.attachToServer(httpServer);

  const uiWss = new WebSocketServer({ noServer: true });
  const uiClients = new Set<WebSocket>();

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/ws/ui') {
        uiWss.handleUpgrade(req, socket, head, (ws) => {
          uiClients.add(ws);
          ws.on('close', () => uiClients.delete(ws));
          ws.on('error', () => uiClients.delete(ws));
        });
      }
    } catch {
      // Ignore
    }
  });

  const broadcastUi = (event: string, data: unknown) => {
    const payload = JSON.stringify({ event, data });
    for (const client of uiClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  pool.on('job_updated', (job) => broadcastUi('job_updated', job));
  pool.on('account_updated', (ev) => broadcastUi('account_updated', ev));
  pool.on('library_updated', (item) => broadcastUi('library_updated', item));
  pool.on('project_updated', (ev) => broadcastUi('project_updated', ev));
  pool.on('pool_updated', (status) => broadcastUi('pool_updated', status));

  let actualPort = requestedPort;
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(requestedPort, host, () => {
      httpServer.removeListener('error', reject);
      const addr = httpServer.address();
      actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
      resolve();
    });
  });

  const baseUrl = `http://${host}:${actualPort}`;
  pool.setHubBaseUrl(baseUrl);

  return {
    app,
    httpServer,
    pool,
    port: actualPort,
    baseUrl,
    close: async () => {
      await pool.closeAllWorkers();
      pool.bridge.closeAll();
      for (const client of uiClients) {
        try {
          client.close();
        } catch {
          // Ignore
        }
      }
      uiWss.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  };
}
