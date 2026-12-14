import crypto from 'node:crypto';
import path from 'node:path';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import {
  PROJECTS_FILE,
  ensureAppDirs,
  loadSettings,
  normalizeAspectRatio,
  normalizeDurationSeconds,
  normalizeOutputsCount,
  normalizeResolution,
  normalizeSubMode,
  normalizeVeoModel,
  type AspectRatio,
  type FlowSubMode,
  type OutputsCount,
  type VeoModelId,
  type VideoResolution
} from './config.js';
import {
  extractVisualBibleFromScenes,
  type AssetKind,
  type ParsedAssetItem,
  type ParsedSceneCamera,
  type ParsedSceneCharacter,
  type ParsedSceneDialogue,
  type ParsedSceneItem,
  type ParsedSceneTimelineBeat,
  type ScriptSourceFormat
} from './scriptParser.js';

export type SceneStatus = 'PENDING' | 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
export type VisualPromptMode = 'raw' | 'clean_t2v' | 'visual_locked';
export type { AssetKind };

export interface ProjectAsset {
  id: string;
  kind: AssetKind;
  name: string;
  prompt: string;
  shortAnchor: string;
  baseAssetId?: string;
  imagePath?: string;
  updatedAt: string;
}

export interface ProjectScene {
  id: string;
  sceneNumber: number;
  shotId: string;
  title: string;
  prompt: string;
  durationSeconds: number;
  resolution?: VideoResolution;
  aspectRatio?: AspectRatio;
  model?: VeoModelId;
  subMode?: FlowSubMode;
  editorialSeconds?: number;
  postMusic?: string;
  negative?: string;
  dialogue?: ParsedSceneDialogue[];
  characters?: ParsedSceneCharacter[];
  environment?: string;
  style?: string;
  camera?: ParsedSceneCamera;
  timeline?: ParsedSceneTimelineBeat[];
  referenceIds: string[];
  continuityFromScene?: number;
  overrideVisualMode?: VisualPromptMode;
  status: SceneStatus;
  activeJobId?: string;
  lastError?: string;
  takeIds: string[];
  selectedTakeId?: string;
  updatedAt: string;
}

export interface VideoProject {
  id: string;
  code: string;
  name: string;
  outputFolderName: string;
  description?: string;
  sourceFormat?: ScriptSourceFormat;
  visualMode: VisualPromptMode;
  assets: ProjectAsset[];
  defaultModel: VeoModelId;
  defaultAspectRatio: AspectRatio;
  defaultResolution: VideoResolution;
  defaultDurationSeconds: number;
  defaultOutputsCount: OutputsCount;
  defaultSubMode: FlowSubMode;
  scenes: ProjectScene[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSummary {
  totalScenes: number;
  completedScenes: number;
  runningScenes: number;
  failedScenes: number;
  pendingScenes: number;
  selectedTakesCount: number;
  assetsTotal: number;
  assetsReady: number;
  outputDir: string;
  assetsDir: string;
}

export interface CreateSceneInput {
  sceneNumber?: number;
  shotId?: string;
  title?: string;
  prompt: string;
  durationSeconds?: number;
  resolution?: string;
  aspectRatio?: string;
  model?: string;
  subMode?: string;
  editorialSeconds?: number;
  postMusic?: string;
  negative?: string;
  dialogue?: ParsedSceneDialogue[];
  characters?: ParsedSceneCharacter[];
  environment?: string;
  style?: string;
  camera?: ParsedSceneCamera;
  timeline?: ParsedSceneTimelineBeat[];
  referenceIds?: string[];
  continuityFromScene?: number;
  overrideVisualMode?: VisualPromptMode;
}

export interface CreateProjectInput {
  code?: string;
  name: string;
  description?: string;
  sourceFormat?: ScriptSourceFormat;
  visualMode?: VisualPromptMode;
  assets?: ParsedAssetItem[];
  defaultModel?: string;
  defaultAspectRatio?: string;
  defaultResolution?: string;
  defaultDurationSeconds?: number;
  defaultOutputsCount?: number;
  defaultSubMode?: string;
  scenes?: CreateSceneInput[];
}

interface ProjectsFileSchema {
  version: 1;
  projects: VideoProject[];
}

export function slugifySafe(text: string, maxLen = 40): string {
  const ascii = String(text || '')
    .replace(/[đĐ]/g, (ch) => (ch === 'đ' ? 'd' : 'D'))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const cleaned = ascii
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');

  if (!cleaned) return 'Item';
  return cleaned.slice(0, maxLen).replace(/_+$/g, '') || 'Item';
}

export function buildProjectDirName(
  code: string | undefined,
  name: string,
  fallbackId: string
): string {
  const cleanCode = code ? slugifySafe(code, 20) : '';
  const cleanName = slugifySafe(name, 48);

  if (cleanCode && cleanName) {
    if (cleanName.toLowerCase().startsWith(cleanCode.toLowerCase())) {
      return cleanName;
    }
    return `${cleanCode}_${cleanName}`;
  }
  return cleanCode || cleanName || fallbackId;
}

export function getProjectOutputDir(project: Pick<VideoProject, 'outputFolderName'>): string {
  const base = loadSettings().outputDir;
  return path.resolve(base, project.outputFolderName);
}

export function getProjectAssetsDir(project: Pick<VideoProject, 'outputFolderName'>): string {
  return path.resolve(getProjectOutputDir(project), 'assets');
}

export function buildSceneFilePath(
  project: Pick<VideoProject, 'outputFolderName'>,
  scene: { sceneNumber: number; title?: string },
  startingTakeNumber: number,
  variationIndex = 0
): { mp4Path: string; takeNumber: number } {
  const dir = getProjectOutputDir(project);
  mkdirSync(dir, { recursive: true });

  const sNum = String(Math.max(1, Math.round(scene.sceneNumber || 1))).padStart(2, '0');
  const titleSlug = slugifySafe(scene.title || `Scene_${sNum}`, 36);
  const varSuffix = variationIndex > 0 ? `_v${variationIndex + 1}` : '';

  let takeNumber = Math.max(1, Math.round(startingTakeNumber || 1));
  while (takeNumber < 999) {
    const filename = `S${sNum}_${titleSlug}_t${takeNumber}${varSuffix}.mp4`;
    const candidate = path.resolve(dir, filename);
    if (!existsSync(candidate)) {
      return { mp4Path: candidate, takeNumber };
    }
    takeNumber++;
  }

  return {
    mp4Path: path.resolve(dir, `S${sNum}_${titleSlug}_t${Date.now()}${varSuffix}.mp4`),
    takeNumber
  };
}

export class ProjectStore {
  private projects: VideoProject[] = [];

  constructor() {
    ensureAppDirs();
    this.load();
  }

  private load(): void {
    if (!existsSync(PROJECTS_FILE)) {
      this.projects = [];
      this.save();
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(PROJECTS_FILE, 'utf-8')) as Partial<ProjectsFileSchema>;
      const list = Array.isArray(parsed.projects) ? parsed.projects : [];
      this.projects = list.map((p) => ({
        ...p,
        visualMode: p.visualMode === 'raw' || p.visualMode === 'clean_t2v' || p.visualMode === 'visual_locked'
          ? p.visualMode
          : 'visual_locked',
        assets: Array.isArray(p.assets) ? p.assets : [],
        scenes: Array.isArray(p.scenes)
          ? p.scenes.map((s) => ({
              ...s,
              referenceIds: Array.isArray(s.referenceIds) ? s.referenceIds : []
            }))
          : []
      }));
    } catch {
      this.projects = [];
    }
  }

  private save(): void {
    ensureAppDirs();
    const payload: ProjectsFileSchema = {
      version: 1,
      projects: this.projects
    };
    const tmp = `${PROJECTS_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
    renameSync(tmp, PROJECTS_FILE);
  }

  list(): VideoProject[] {
    this.load();
    return [...this.projects];
  }

  get(id: string): VideoProject | undefined {
    this.load();
    return this.projects.find((p) => p.id === id);
  }

  getSummary(project: VideoProject): ProjectSummary {
    let completedScenes = 0;
    let runningScenes = 0;
    let failedScenes = 0;
    let pendingScenes = 0;
    let selectedTakesCount = 0;

    for (const s of project.scenes) {
      if (s.selectedTakeId || s.takeIds.length > 0) selectedTakesCount++;
      if (s.status === 'COMPLETED' || s.takeIds.length > 0) {
        completedScenes++;
      } else if (s.status === 'QUEUED' || s.status === 'RUNNING') {
        runningScenes++;
      } else if (s.status === 'FAILED') {
        failedScenes++;
      } else {
        pendingScenes++;
      }
    }

    const assets = project.assets || [];
    const assetsReady = assets.filter((a) => Boolean(a.imagePath && existsSync(a.imagePath))).length;

    return {
      totalScenes: project.scenes.length,
      completedScenes,
      runningScenes,
      failedScenes,
      pendingScenes,
      selectedTakesCount,
      assetsTotal: assets.length,
      assetsReady,
      outputDir: getProjectOutputDir(project),
      assetsDir: getProjectAssetsDir(project)
    };
  }

  private normalizeSceneInput(input: CreateSceneInput, fallbackNumber: number): ProjectScene {
    const sceneNumber = Math.max(
      1,
      Math.round(typeof input.sceneNumber === 'number' && Number.isFinite(input.sceneNumber) ? input.sceneNumber : fallbackNumber)
    );
    const shotId =
      input.shotId && input.shotId.trim()
        ? input.shotId.trim().padStart(2, '0')
        : String(sceneNumber).padStart(2, '0');

    return {
      id: `sc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      sceneNumber,
      shotId,
      title: (input.title || `Scene ${shotId}`).trim(),
      prompt: String(input.prompt || '').trim(),
      durationSeconds: normalizeDurationSeconds(input.durationSeconds),
      resolution: input.resolution ? normalizeResolution(input.resolution) : undefined,
      aspectRatio: input.aspectRatio ? normalizeAspectRatio(input.aspectRatio) : undefined,
      model: input.model ? normalizeVeoModel(input.model) : undefined,
      subMode: input.subMode ? normalizeSubMode(input.subMode) : undefined,
      editorialSeconds: input.editorialSeconds,
      postMusic: input.postMusic,
      negative: input.negative,
      dialogue: input.dialogue,
      characters: input.characters,
      environment: input.environment,
      style: input.style,
      camera: input.camera,
      timeline: input.timeline,
      referenceIds: Array.isArray(input.referenceIds) ? input.referenceIds.slice(0, 3) : [],
      continuityFromScene: input.continuityFromScene,
      overrideVisualMode: input.overrideVisualMode,
      status: 'PENDING',
      takeIds: [],
      updatedAt: new Date().toISOString()
    };
  }

  create(input: CreateProjectInput): VideoProject {
    this.load();
    const settings = loadSettings();
    const id = `prj_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const name = (input.name || 'Untitled Project').trim();
    const code = (input.code || slugifySafe(name, 12)).trim().toUpperCase();

    let baseDirName = buildProjectDirName(code, name, id);
    let uniqueDirName = baseDirName;
    let suffix = 2;
    const usedDirs = new Set(this.projects.map((p) => p.outputFolderName.toLowerCase()));
    while (usedDirs.has(uniqueDirName.toLowerCase())) {
      uniqueDirName = `${baseDirName}_${suffix++}`;
    }

    const now = new Date().toISOString();
    const scenes = (input.scenes || [])
      .map((s, idx) => this.normalizeSceneInput(s, idx + 1))
      .sort((a, b) => a.sceneNumber - b.sceneNumber);

    const assets: ProjectAsset[] = (input.assets || []).map((a) => ({
      id: a.id,
      kind: a.kind,
      name: a.name,
      prompt: a.prompt,
      shortAnchor: a.shortAnchor,
      ...(a.baseAssetId ? { baseAssetId: a.baseAssetId } : {}),
      updatedAt: now
    }));

    const project: VideoProject = {
      id,
      code,
      name,
      outputFolderName: uniqueDirName,
      description: input.description?.trim() || undefined,
      sourceFormat: input.sourceFormat || 'manual',
      visualMode: input.visualMode || 'visual_locked',
      assets,
      defaultModel: normalizeVeoModel(input.defaultModel || settings.defaultModel),
      defaultAspectRatio: normalizeAspectRatio(input.defaultAspectRatio || settings.defaultAspectRatio),
      defaultResolution: normalizeResolution(input.defaultResolution || settings.defaultResolution),
      defaultDurationSeconds: normalizeDurationSeconds(
        input.defaultDurationSeconds ?? settings.defaultDurationSeconds
      ),
      defaultOutputsCount: normalizeOutputsCount(
        input.defaultOutputsCount ?? settings.defaultOutputsCount
      ),
      defaultSubMode: normalizeSubMode(input.defaultSubMode || settings.defaultSubMode),
      scenes,
      createdAt: now,
      updatedAt: now
    };

    mkdirSync(getProjectOutputDir(project), { recursive: true });
    mkdirSync(getProjectAssetsDir(project), { recursive: true });
    this.projects.unshift(project);
    this.save();
    return project;
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        VideoProject,
        | 'code'
        | 'name'
        | 'description'
        | 'visualMode'
        | 'defaultModel'
        | 'defaultAspectRatio'
        | 'defaultResolution'
        | 'defaultDurationSeconds'
        | 'defaultOutputsCount'
        | 'defaultSubMode'
      >
    >
  ): VideoProject | null {
    this.load();
    const idx = this.projects.findIndex((p) => p.id === id);
    if (idx === -1) return null;

    const current = this.projects[idx];
    this.projects[idx] = {
      ...current,
      ...(patch.code !== undefined ? { code: patch.code.trim().toUpperCase() } : {}),
      ...(patch.name !== undefined && patch.name.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.visualMode === 'raw' || patch.visualMode === 'clean_t2v' || patch.visualMode === 'visual_locked'
        ? { visualMode: patch.visualMode }
        : {}),
      ...(patch.defaultModel !== undefined ? { defaultModel: normalizeVeoModel(patch.defaultModel) } : {}),
      ...(patch.defaultAspectRatio !== undefined
        ? { defaultAspectRatio: normalizeAspectRatio(patch.defaultAspectRatio) }
        : {}),
      ...(patch.defaultResolution !== undefined
        ? { defaultResolution: normalizeResolution(patch.defaultResolution) }
        : {}),
      ...(patch.defaultDurationSeconds !== undefined
        ? { defaultDurationSeconds: normalizeDurationSeconds(patch.defaultDurationSeconds) }
        : {}),
      ...(patch.defaultOutputsCount !== undefined
        ? { defaultOutputsCount: normalizeOutputsCount(patch.defaultOutputsCount) }
        : {}),
      ...(patch.defaultSubMode !== undefined ? { defaultSubMode: normalizeSubMode(patch.defaultSubMode) } : {}),
      updatedAt: new Date().toISOString()
    };

    this.save();
    return this.projects[idx];
  }

  delete(id: string, removeFiles = false): boolean {
    this.load();
    const target = this.projects.find((p) => p.id === id);
    if (!target) return false;

    this.projects = this.projects.filter((p) => p.id !== id);
    this.save();

    if (removeFiles) {
      const dir = getProjectOutputDir(target);
      if (existsSync(dir)) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // Ignore locked files
        }
      }
    }
    return true;
  }

  findScene(projectId: string, sceneIdOrNumber: string | number): ProjectScene | undefined {
    const project = this.get(projectId);
    if (!project) return undefined;
    if (typeof sceneIdOrNumber === 'number') {
      return project.scenes.find((s) => s.sceneNumber === sceneIdOrNumber);
    }
    return (
      project.scenes.find((s) => s.id === sceneIdOrNumber) ||
      (/^\d+$/.test(sceneIdOrNumber)
        ? project.scenes.find((s) => s.sceneNumber === Number(sceneIdOrNumber))
        : undefined)
    );
  }

  addScene(projectId: string, input: CreateSceneInput): ProjectScene | null {
    this.load();
    const idx = this.projects.findIndex((p) => p.id === projectId);
    if (idx === -1) return null;

    const project = this.projects[idx];
    const maxNum = project.scenes.reduce((max, s) => Math.max(max, s.sceneNumber), 0);
    const scene = this.normalizeSceneInput(input, maxNum + 1);
    project.scenes.push(scene);
    project.scenes.sort((a, b) => a.sceneNumber - b.sceneNumber);
    project.updatedAt = new Date().toISOString();
    this.save();
    return scene;
  }

  updateScene(
    projectId: string,
    sceneId: string,
    patch: Partial<{
      sceneNumber: number;
      title: string;
      prompt: string;
      durationSeconds: number;
      resolution: string | null;
      aspectRatio: string | null;
      model: string | null;
      subMode: string | null;
      selectedTakeId: string | null;
      status: SceneStatus;
      referenceIds: string[];
      continuityFromScene: number | null;
      overrideVisualMode: VisualPromptMode | null;
    }>
  ): ProjectScene | null {
    this.load();
    const pIdx = this.projects.findIndex((p) => p.id === projectId);
    if (pIdx === -1) return null;

    const project = this.projects[pIdx];
    const sIdx = project.scenes.findIndex(
      (s) => s.id === sceneId || (/^\d+$/.test(sceneId) && s.sceneNumber === Number(sceneId))
    );
    if (sIdx === -1) return null;

    const cur = project.scenes[sIdx];
    const nextNum =
      typeof patch.sceneNumber === 'number' && Number.isFinite(patch.sceneNumber)
        ? Math.max(1, Math.round(patch.sceneNumber))
        : cur.sceneNumber;

    const updated: ProjectScene = {
      ...cur,
      sceneNumber: nextNum,
      shotId: String(nextNum).padStart(2, '0'),
      ...(patch.title !== undefined && patch.title.trim() ? { title: patch.title.trim() } : {}),
      ...(patch.prompt !== undefined ? { prompt: patch.prompt.trim() } : {}),
      ...(patch.durationSeconds !== undefined
        ? { durationSeconds: normalizeDurationSeconds(patch.durationSeconds) }
        : {}),
      ...(patch.resolution !== undefined
        ? { resolution: patch.resolution ? normalizeResolution(patch.resolution) : undefined }
        : {}),
      ...(patch.aspectRatio !== undefined
        ? { aspectRatio: patch.aspectRatio ? normalizeAspectRatio(patch.aspectRatio) : undefined }
        : {}),
      ...(patch.model !== undefined
        ? { model: patch.model ? normalizeVeoModel(patch.model) : undefined }
        : {}),
      ...(patch.subMode !== undefined
        ? { subMode: patch.subMode ? normalizeSubMode(patch.subMode) : undefined }
        : {}),
      ...(patch.selectedTakeId !== undefined
        ? { selectedTakeId: patch.selectedTakeId || undefined }
        : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.referenceIds !== undefined
        ? { referenceIds: Array.isArray(patch.referenceIds) ? patch.referenceIds.map(String).slice(0, 3) : [] }
        : {}),
      ...(patch.continuityFromScene !== undefined
        ? {
            continuityFromScene:
              typeof patch.continuityFromScene === 'number' && Number.isFinite(patch.continuityFromScene) && patch.continuityFromScene >= 1
                ? Math.round(patch.continuityFromScene)
                : undefined
          }
        : {}),
      ...(patch.overrideVisualMode !== undefined
        ? { overrideVisualMode: patch.overrideVisualMode || undefined }
        : {}),
      updatedAt: new Date().toISOString()
    };

    project.scenes[sIdx] = updated;
    project.scenes.sort((a, b) => a.sceneNumber - b.sceneNumber);
    project.updatedAt = new Date().toISOString();
    this.save();
    return updated;
  }

  getAsset(projectId: string, assetId: string): ProjectAsset | undefined {
    const project = this.get(projectId);
    return project?.assets?.find((a) => a.id === assetId);
  }

  upsertAsset(
    projectId: string,
    input: {
      id: string;
      kind?: AssetKind;
      name?: string;
      prompt?: string;
      shortAnchor?: string;
      baseAssetId?: string | null;
      imagePath?: string;
    }
  ): ProjectAsset | null {
    this.load();
    const project = this.projects.find((p) => p.id === projectId);
    if (!project) return null;

    const cleanId = input.id.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_');
    if (!cleanId) return null;

    const now = new Date().toISOString();
    const existingIdx = project.assets.findIndex((a) => a.id.toLowerCase() === cleanId.toLowerCase());
    if (existingIdx !== -1) {
      const cur = project.assets[existingIdx];
      const next: ProjectAsset = {
        ...cur,
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.name !== undefined && input.name.trim() ? { name: input.name.trim() } : {}),
        ...(input.prompt !== undefined ? { prompt: input.prompt.trim() } : {}),
        ...(input.shortAnchor !== undefined ? { shortAnchor: input.shortAnchor.trim() } : {}),
        ...(input.baseAssetId !== undefined ? { baseAssetId: input.baseAssetId || undefined } : {}),
        ...(input.imagePath !== undefined ? { imagePath: input.imagePath || undefined } : {}),
        updatedAt: now
      };
      project.assets[existingIdx] = next;
      project.updatedAt = now;
      this.save();
      return next;
    }

    const created: ProjectAsset = {
      id: cleanId,
      kind: input.kind || 'character',
      name: (input.name || cleanId).trim(),
      prompt: (input.prompt || '').trim(),
      shortAnchor: (input.shortAnchor || input.name || cleanId).trim(),
      ...(input.baseAssetId ? { baseAssetId: input.baseAssetId } : {}),
      ...(input.imagePath ? { imagePath: input.imagePath } : {}),
      updatedAt: now
    };
    project.assets.push(created);
    project.updatedAt = now;
    this.save();
    return created;
  }

  setAssetImage(projectId: string, assetId: string, imagePath: string): ProjectAsset | null {
    return this.upsertAsset(projectId, { id: assetId, imagePath: path.resolve(imagePath) });
  }

  deleteAsset(projectId: string, assetId: string): boolean {
    this.load();
    const project = this.projects.find((p) => p.id === projectId);
    if (!project) return false;
    const before = project.assets.length;
    project.assets = project.assets.filter((a) => a.id !== assetId);
    if (project.assets.length === before) return false;
    for (const scene of project.scenes) {
      if (scene.referenceIds?.includes(assetId)) {
        scene.referenceIds = scene.referenceIds.filter((id) => id !== assetId);
      }
    }
    project.updatedAt = new Date().toISOString();
    this.save();
    return true;
  }

  /**
   * Heuristic parser for legacy imported scenes that lack structured characters[] / environment.
   */
  private inferStructuredFieldsFromPrompt(scene: ProjectScene): ParsedSceneItem {
    if (scene.characters && scene.characters.length > 0 && scene.environment) {
      return scene;
    }
    const lines = scene.prompt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const characters: ParsedSceneCharacter[] = [];
    let environment = scene.environment;
    let style = scene.style;

    for (const line of lines) {
      const charMatch = line.match(/^([A-Z][a-zA-Z]{1,24})\s+is\s+(?:a|an)\s+(.+)$/);
      if (charMatch) {
        const name = charMatch[1];
        const lower = line.toLowerCase();
        // Split expression tail if present (e.g. ". frightened.")
        const withoutAnatomy = line.replace(/\.\s+(?:Adult stylized|One whole fruit).*$/i, '').trim();
        let id = `${name.charAt(0).toUpperCase()}1`;
        if (name.toLowerCase() === 'penny') {
          if (lower.includes('many tiny ruby arils')) id = 'P1';
          else if (lower.includes('three faint ruby arils')) id = 'P2';
          else if (lower.includes('dark temples with no visible arils')) id = 'P3';
          else if (lower.includes('over her heart')) id = 'P4';
        }
        const anatomyMatch = line.match(/((?:Adult stylized|One whole fruit)[^.]+\.[^.]*\.)/i);
        characters.push({
          id,
          name,
          descriptor: withoutAnatomy,
          anatomy: anatomyMatch ? anatomyMatch[1] : undefined
        });
      }

      if (!environment && /^[A-Z][a-zA-Z]+,\s+[^.]+\.\s+(?:Soft|Warm|Cool|Moody)/i.test(line)) {
        const parts = line.split('.');
        environment = parts[0]?.trim();
        const stylePart = parts.slice(2).join('.').trim();
        if (stylePart) style = stylePart;
      }
    }

    return {
      ...scene,
      characters: scene.characters?.length ? scene.characters : characters,
      environment: scene.environment || environment,
      style: scene.style || style
    };
  }

  autoExtractAssetsFromScenes(
    projectId: string,
    fallbackParsed?: { scenes?: ParsedSceneItem[]; assets?: ParsedAssetItem[] }
  ): VideoProject | null {
    this.load();
    const project = this.projects.find((p) => p.id === projectId);
    if (!project) return null;

    const fallbackMap = new Map<number, ParsedSceneItem>();
    for (const fs of fallbackParsed?.scenes || []) {
      fallbackMap.set(fs.sceneNumber, fs);
    }

    const preparedScenes: ParsedSceneItem[] = project.scenes.map((sc) => {
      const fb = fallbackMap.get(sc.sceneNumber);
      const merged: ProjectScene = fb
        ? {
            ...sc,
            characters: fb.characters || sc.characters,
            environment: fb.environment || sc.environment,
            style: fb.style || sc.style,
            camera: fb.camera || sc.camera,
            timeline: fb.timeline || sc.timeline,
            continuityFromScene: fb.continuityFromScene ?? sc.continuityFromScene
          }
        : sc;
      return this.inferStructuredFieldsFromPrompt(merged);
    });

    const { assets: extracted, enrichedScenes } = extractVisualBibleFromScenes(
      preparedScenes,
      fallbackParsed?.assets || []
    );

    const now = new Date().toISOString();
    const existingById = new Map(project.assets.map((a) => [a.id, a]));
    for (const ex of extracted) {
      const prev = existingById.get(ex.id);
      if (prev) {
        existingById.set(ex.id, {
          ...prev,
          kind: ex.kind,
          name: prev.name || ex.name,
          prompt: prev.prompt || ex.prompt,
          shortAnchor: prev.shortAnchor || ex.shortAnchor,
          baseAssetId: prev.baseAssetId || ex.baseAssetId,
          updatedAt: now
        });
      } else {
        existingById.set(ex.id, { ...ex, updatedAt: now });
      }
    }
    project.assets = Array.from(existingById.values());

    // Enrich scenes preserving existing user overrides
    const enrichedMap = new Map(enrichedScenes.map((s) => [s.sceneNumber, s]));
    project.scenes = project.scenes.map((sc) => {
      const en = enrichedMap.get(sc.sceneNumber);
      if (!en) return sc;
      return {
        ...sc,
        characters: sc.characters?.length ? sc.characters : en.characters,
        environment: sc.environment || en.environment,
        style: sc.style || en.style,
        camera: sc.camera || en.camera,
        timeline: sc.timeline || en.timeline,
        referenceIds: sc.referenceIds?.length ? sc.referenceIds : en.referenceIds || [],
        continuityFromScene: sc.continuityFromScene ?? en.continuityFromScene,
        updatedAt: now
      };
    });

    project.updatedAt = now;
    mkdirSync(getProjectAssetsDir(project), { recursive: true });
    this.save();
    return project;
  }

  deleteScene(projectId: string, sceneId: string): boolean {
    this.load();
    const pIdx = this.projects.findIndex((p) => p.id === projectId);
    if (pIdx === -1) return false;
    const before = this.projects[pIdx].scenes.length;
    this.projects[pIdx].scenes = this.projects[pIdx].scenes.filter((s) => s.id !== sceneId);
    if (this.projects[pIdx].scenes.length === before) return false;
    this.projects[pIdx].updatedAt = new Date().toISOString();
    this.save();
    return true;
  }

  getNextTakeNumber(projectId: string, sceneId: string): number {
    const scene = this.findScene(projectId, sceneId);
    if (!scene) return 1;
    return scene.takeIds.length + 1;
  }

  markSceneJobState(
    projectId: string,
    sceneId: string,
    status: SceneStatus,
    activeJobId?: string,
    lastError?: string
  ): ProjectScene | null {
    this.load();
    const project = this.projects.find((p) => p.id === projectId);
    if (!project) return null;
    const scene = project.scenes.find((s) => s.id === sceneId);
    if (!scene) return null;

    if (status === 'FAILED' && scene.takeIds.length > 0) {
      scene.status = 'COMPLETED';
    } else {
      scene.status = status;
    }
    scene.activeJobId = activeJobId;
    scene.lastError = lastError;
    scene.updatedAt = new Date().toISOString();
    project.updatedAt = scene.updatedAt;
    this.save();
    return scene;
  }

  recordSceneTake(
    projectId: string,
    sceneId: string,
    libraryItemId: string,
    autoSelect = true
  ): ProjectScene | null {
    this.load();
    const project = this.projects.find((p) => p.id === projectId);
    if (!project) return null;
    const scene = project.scenes.find((s) => s.id === sceneId);
    if (!scene) return null;

    if (!scene.takeIds.includes(libraryItemId)) {
      scene.takeIds.push(libraryItemId);
    }
    if (autoSelect || !scene.selectedTakeId) {
      scene.selectedTakeId = libraryItemId;
    }
    scene.status = 'COMPLETED';
    scene.activeJobId = undefined;
    scene.lastError = undefined;
    scene.updatedAt = new Date().toISOString();
    project.updatedAt = scene.updatedAt;
    this.save();
    return scene;
  }

  removeTakeReference(libraryItemId: string): string[] {
    this.load();
    const affectedProjectIds: string[] = [];
    for (const project of this.projects) {
      let changed = false;
      for (const scene of project.scenes) {
        if (scene.takeIds.includes(libraryItemId)) {
          scene.takeIds = scene.takeIds.filter((id) => id !== libraryItemId);
          if (scene.selectedTakeId === libraryItemId) {
            scene.selectedTakeId = scene.takeIds[scene.takeIds.length - 1];
          }
          if (scene.takeIds.length === 0 && scene.status === 'COMPLETED') {
            scene.status = 'PENDING';
          }
          scene.updatedAt = new Date().toISOString();
          changed = true;
        }
      }
      if (changed) {
        project.updatedAt = new Date().toISOString();
        affectedProjectIds.push(project.id);
      }
    }
    if (affectedProjectIds.length > 0) {
      this.save();
    }
    return affectedProjectIds;
  }
}
