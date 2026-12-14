import path from 'node:path';
import {
  DURATION_RANGE,
  normalizeAspectRatio,
  normalizeDurationSeconds,
  normalizeResolution,
  normalizeSubMode,
  normalizeVeoModel,
  type AspectRatio,
  type FlowSubMode,
  type VeoModelId,
  type VideoResolution
} from './config.js';
import { sanitizeVideoPrompt } from './videoUtils.js';

export type ScriptSourceFormat = 'phase4_json' | 'flow_txt' | 'plain_lines' | 'manual';
export type AssetKind = 'character' | 'prop' | 'location';

export interface ParsedSceneDialogue {
  speaker?: string;
  line?: string;
  time?: string;
}

export interface ParsedSceneCharacter {
  id: string;
  name: string;
  descriptor?: string;
  anatomy?: string;
  scale?: string;
  expression?: string;
  action?: string;
}

export interface ParsedSceneCamera {
  movement?: string;
  speed?: string;
  stabilization?: string;
}

export interface ParsedSceneTimelineBeat {
  time?: string;
  beat?: string;
}

export interface ParsedAssetItem {
  id: string;
  kind: AssetKind;
  name: string;
  prompt: string;
  shortAnchor: string;
  baseAssetId?: string;
}

export interface ParsedSceneItem {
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
  referenceIds?: string[];
  continuityFromScene?: number;
}

export interface ParsedScriptResult {
  format: ScriptSourceFormat;
  suggestedCode?: string;
  suggestedName?: string;
  defaultAspectRatio?: AspectRatio;
  defaultResolution?: VideoResolution;
  defaultModel?: VeoModelId;
  scenes: ParsedSceneItem[];
  assets: ParsedAssetItem[];
  warnings: string[];
}

function inferProjectMeta(
  rawContent: string,
  filename?: string
): { suggestedCode?: string; suggestedName?: string } {
  let suggestedCode: string | undefined;
  let suggestedName: string | undefined;

  const lines = rawContent.split(/\r?\n/).slice(0, 20);
  for (const line of lines) {
    const m = line.match(/^#\s+(.+)$/);
    if (!m) continue;
    const heading = m[1].trim();
    if (!heading || /^scene\s+\d+/i.test(heading)) continue;

    const splitMatch = heading.match(/^([A-Za-z]{1,8}[-_]?\d+)\s*[·|\-–—:]\s*(.+)$/);
    if (splitMatch) {
      suggestedCode = splitMatch[1].trim().toUpperCase();
      suggestedName = splitMatch[2].trim();
    } else {
      suggestedName = heading;
    }
    break;
  }

  if (filename) {
    const base = path.basename(filename, path.extname(filename)).trim();
    const codeMatch = base.match(/\b(EP\d+|S\d+E\d+|[A-Z]{2,6}[-_]?\d+)\b/i);
    if (!suggestedCode && codeMatch) {
      suggestedCode = codeMatch[1].toUpperCase();
    }
    if (!suggestedName && base && !/^(phase\s*\d+|scenes?|prompts?)$/i.test(base)) {
      suggestedName = base.replace(/[-_]+/g, ' ').trim();
    }
  }

  return { suggestedCode, suggestedName };
}

function inferAspectFromText(text: string): AspectRatio | undefined {
  const head = text.slice(0, 220).toLowerCase();
  if (head.includes('9:16') || head.includes('vertical') || head.includes('portrait')) {
    return '9:16';
  }
  if (head.includes('16:9') || head.includes('horizontal') || head.includes('landscape') || head.includes('widescreen')) {
    return '16:9';
  }
  return undefined;
}

export function normalizeLocationInfo(rawEnv?: string): { id: string; cleanName: string } | null {
  if (!rawEnv || !rawEnv.trim()) return null;
  let cleaned = rawEnv.trim();
  // Strip city prefix like "Miami, " and temporal suffixes ("at dusk", "on night two", "three nights earlier", etc.)
  cleaned = cleaned.replace(/^[A-Za-zÀ-ỹ\s]+,\s*/i, '').trim();
  cleaned = cleaned
    .replace(
      /\s+\b(?:three\s+nights\s+earlier|the\s+next\s+morning|the\s+following\s+morning|the\s+same\s+morning|the\s+next\s+day|on\s+night\s+\w+|at\s+dusk|at\s+golden\s+hour|at\s+sunset|at\s+blue\s+hour|at\s+night|at\s+dawn|at\s+noon)\b.*$/gi,
      ''
    )
    .replace(/\s+(?:three\s+nights\s+earlier|at\s+dusk|at\s+golden\s+hour|at\s+sunset|at\s+blue\s+hour|at\s+night)\b/gi, '')
    .trim();

  if (!cleaned) cleaned = rawEnv.trim();
  const slug = cleaned
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  if (!slug) return null;
  return {
    id: `LOC_${slug}`,
    cleanName: cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
  };
}

function buildCharacterShortAnchor(char: ParsedSceneCharacter): string {
  const desc = (char.descriptor || '').trim();
  if (!desc) return char.name;
  // Take concise core visual clause (before full outfit listing) + distinctive tail (e.g. temples / arils)
  const parts = desc.split(',').map((p) => p.trim()).filter(Boolean);
  const head = parts[0] || char.name;
  const tail = parts.length > 2 ? parts[parts.length - 1].replace(/^and\s+/i, '') : '';
  const pieces = [head];
  if (parts.length > 1 && parts[1].length < 48) pieces.push(parts[1]);
  if (tail && !head.includes(tail)) pieces.push(tail);
  return pieces.join(', ').slice(0, 140);
}

export function extractVisualBibleFromScenes(
  scenes: ParsedSceneItem[],
  explicitAssets: ParsedAssetItem[] = []
): { assets: ParsedAssetItem[]; enrichedScenes: ParsedSceneItem[] } {
  const assetMap = new Map<string, ParsedAssetItem>();
  for (const explicit of explicitAssets) {
    assetMap.set(explicit.id, explicit);
  }

  const firstIdByCharName = new Map<string, string>();
  const locCounts = new Map<string, { cleanName: string; rawSample: string; count: number; styleSample?: string }>();
  let jarMentions = 0;

  // Pass 1: characters + location frequency
  for (const scene of scenes) {
    if ((scene.prompt || '').toLowerCase().includes('ruby arils') && (scene.prompt || '').toLowerCase().includes('jar')) {
      jarMentions++;
    }

    for (const c of scene.characters || []) {
      const charId = String(c.id || '').trim();
      if (!charId) continue;
      const nameKey = String(c.name || charId).trim().toLowerCase();
      const firstId = firstIdByCharName.get(nameKey);
      if (!firstId) {
        firstIdByCharName.set(nameKey, charId);
      }

      if (!assetMap.has(charId)) {
        const baseAssetId = firstId && firstId !== charId ? firstId : undefined;
        const styleBase =
          (scene.style || '3D animated feature-film cinematography, high-end stylized CGI, shallow depth of field')
            .replace(/feature-film\s+still\b/gi, 'feature-film character design sheet')
            .replace(/\bstill\b/gi, 'character portrait');

        const basePrefix = baseAssetId
          ? `Keep the EXACT same character face, body proportions, hair bun, calyx, and ivory linen midi dress from the attached ${baseAssetId} reference image. Apply ONLY the following botanical state variation on a clean neutral studio grey-teal background: `
          : '3D animated feature-film character design sheet, neutral studio grey-teal background, clear 3/4 upper-body portrait facing camera, soft rim lighting, single character centered, no text, no watermark. ';

        const prompt = sanitizeVideoPrompt(
          `${basePrefix}${c.descriptor || c.name} ${c.anatomy || ''} Style: ${styleBase}`
        );

        assetMap.set(charId, {
          id: charId,
          kind: 'character',
          name: baseAssetId ? `${c.name} (${charId})` : c.name,
          prompt,
          shortAnchor: buildCharacterShortAnchor(c),
          ...(baseAssetId ? { baseAssetId } : {})
        });
      }
    }

    const loc = normalizeLocationInfo(scene.environment);
    if (loc) {
      const cur = locCounts.get(loc.id);
      if (cur) {
        cur.count++;
      } else {
        locCounts.set(loc.id, {
          cleanName: loc.cleanName,
          rawSample: scene.environment || loc.cleanName,
          count: 1,
          styleSample: scene.style
        });
      }
    }
  }

  // Pass 2: Locations (keep recurring or any distinct locations)
  for (const [locId, info] of locCounts.entries()) {
    if (!assetMap.has(locId)) {
      const styleBase = (info.styleSample || '3D animated feature-film background art, stylized CGI')
        .replace(/feature-film\s+still\b/gi, 'feature-film environment background art');
      assetMap.set(locId, {
        id: locId,
        kind: 'location',
        name: info.cleanName,
        prompt: sanitizeVideoPrompt(
          `${styleBase}. Empty architectural location reference of ${info.rawSample}, rich botanical & interior prop details, soft atmospheric teal shadows with warm highlights, STRICTLY NO characters, NO people, NO silhouettes, no text.`
        ),
        shortAnchor: info.cleanName
      });
    }
  }

  // Pass 2b: Auto-detect iconic glowing jar prop if recurring across >= 2 scenes
  if (jarMentions >= 2 && !assetMap.has('PROP_JAR')) {
    assetMap.set('PROP_JAR', {
      id: 'PROP_JAR',
      kind: 'prop',
      name: 'Lọ hạt ruby',
      prompt: sanitizeVideoPrompt(
        '3D animated feature-film prop design sheet on neutral dark slate studio background, single isolated palm-sized clear cylindrical glass jar with fluted brass lid, navy neck ribbon, filled with luminous glowing ruby pomegranate arils, crisp macro glass refraction, no hands, no characters, no text.'
      ),
      shortAnchor: 'palm-sized clear cylindrical glass jar with fluted brass lid, navy ribbon, luminous ruby arils'
    });
  }

  // Pass 3: Suggest up to 3 referenceIds per scene when empty
  const enrichedScenes = scenes.map((scene) => {
    if (Array.isArray(scene.referenceIds) && scene.referenceIds.length > 0) {
      return scene;
    }
    const picks: string[] = [];
    for (const c of scene.characters || []) {
      if (c.id && assetMap.has(c.id) && !picks.includes(c.id)) {
        picks.push(c.id);
      }
      if (picks.length >= 3) break;
    }
    if (
      picks.length < 3 &&
      assetMap.has('PROP_JAR') &&
      (scene.prompt || '').toLowerCase().includes('jar')
    ) {
      picks.push('PROP_JAR');
    }
    if (picks.length < 3) {
      const loc = normalizeLocationInfo(scene.environment);
      if (loc && assetMap.has(loc.id) && !picks.includes(loc.id)) {
        picks.push(loc.id);
      }
    }
    return {
      ...scene,
      referenceIds: picks
    };
  });

  return {
    assets: Array.from(assetMap.values()),
    enrichedScenes
  };
}

function parseExplicitVisualBibleBlock(
  obj: Record<string, unknown>,
  out: ParsedAssetItem[]
): void {
  const list = Array.isArray(obj.assets) ? obj.assets : [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const id = String(item.id || '').trim();
    const prompt = sanitizeVideoPrompt(String(item.prompt || ''));
    if (!id || !prompt) continue;
    const kindRaw = String(item.kind || 'character').toLowerCase();
    const kind: AssetKind =
      kindRaw === 'location' ? 'location' : kindRaw === 'prop' ? 'prop' : 'character';
    out.push({
      id,
      kind,
      name: String(item.name || id).trim(),
      prompt,
      shortAnchor: String(item.short_anchor || item.shortAnchor || item.name || id).trim(),
      ...(typeof item.base_asset_id === 'string' && item.base_asset_id.trim()
        ? { baseAssetId: item.base_asset_id.trim() }
        : typeof item.baseAssetId === 'string' && item.baseAssetId.trim()
          ? { baseAssetId: item.baseAssetId.trim() }
          : {})
    });
  }
}

function parsePhase4JsonScript(
  rawContent: string,
  warnings: string[]
): { scenes: ParsedSceneItem[]; explicitAssets: ParsedAssetItem[] } {
  const scenes: ParsedSceneItem[] = [];
  const explicitAssets: ParsedAssetItem[] = [];
  const fenceRegex = /```json\s*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let blockIndex = 0;

  while ((match = fenceRegex.exec(rawContent)) !== null) {
    blockIndex++;
    const jsonBody = match[1].trim();
    if (!jsonBody) continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(jsonBody) as Record<string, unknown>;
    } catch (err) {
      warnings.push(`Khối JSON #${blockIndex} không hợp lệ: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    if (String(obj.type || '').toLowerCase() === 'visual_bible' || Array.isArray(obj.assets)) {
      parseExplicitVisualBibleBlock(obj, explicitAssets);
      if (!obj.prompt) continue;
    }

    const rawPrompt = typeof obj.prompt === 'string' ? sanitizeVideoPrompt(obj.prompt) : '';
    if (!rawPrompt) {
      if (obj.scene_number === undefined && obj.shot_id === undefined) continue;
      warnings.push(`Cảnh #${blockIndex} thiếu trường "prompt", đã bỏ qua.`);
      continue;
    }

    const preceding = rawContent.slice(Math.max(0, match.index - 350), match.index);
    const headingMatches = Array.from(preceding.matchAll(/^#{1,4}\s*Scene\s+(\d+)\s*[:\-–—.]?\s*(.*)$/gim));
    const lastHeading = headingMatches.length > 0 ? headingMatches[headingMatches.length - 1] : null;
    const headingNum = lastHeading ? Number(lastHeading[1]) : undefined;
    const headingTitle = lastHeading ? lastHeading[2].replace(/\(\s*[\d.]+\s*s\s*\)\s*$/i, '').trim() : undefined;

    const rawNum =
      typeof obj.scene_number === 'number' && Number.isFinite(obj.scene_number)
        ? obj.scene_number
        : typeof obj.shot_id === 'string' && /^\d+$/.test(obj.shot_id.trim())
          ? Number(obj.shot_id.trim())
          : headingNum || scenes.length + 1;

    const sceneNumber = Math.max(1, Math.round(rawNum));
    const shotId =
      typeof obj.shot_id === 'string' && obj.shot_id.trim()
        ? obj.shot_id.trim().padStart(2, '0')
        : String(sceneNumber).padStart(2, '0');

    const title = String(obj.scene_title || obj.title || headingTitle || `Scene ${shotId}`).trim();

    const durationSeconds =
      typeof obj.duration_seconds === 'number' && Number.isFinite(obj.duration_seconds)
        ? normalizeDurationSeconds(obj.duration_seconds)
        : DURATION_RANGE.default;

    const resolution =
      typeof obj.resolution === 'string' && obj.resolution.trim()
        ? normalizeResolution(obj.resolution)
        : undefined;

    const aspectRatio =
      typeof obj.aspect_ratio === 'string' && obj.aspect_ratio.trim()
        ? normalizeAspectRatio(obj.aspect_ratio)
        : inferAspectFromText(rawPrompt);

    const model =
      typeof obj.model === 'string' && obj.model.trim()
        ? normalizeVeoModel(obj.model)
        : undefined;

    const subMode =
      typeof obj.mode === 'string' && obj.mode.trim()
        ? obj.mode.toLowerCase().includes('ingredient')
          ? normalizeSubMode('ingredients')
          : normalizeSubMode('frames')
        : undefined;

    const editorialSeconds =
      typeof obj.editorial_seconds === 'number' && Number.isFinite(obj.editorial_seconds)
        ? obj.editorial_seconds
        : undefined;

    const audioObj =
      obj.audio && typeof obj.audio === 'object' ? (obj.audio as Record<string, unknown>) : undefined;
    const postMusic =
      audioObj && typeof audioObj.post_music === 'string' && audioObj.post_music.trim()
        ? audioObj.post_music.trim()
        : undefined;

    const negative =
      typeof obj.negative === 'string' && obj.negative.trim() ? obj.negative.trim() : undefined;

    const dialogue: ParsedSceneDialogue[] | undefined = Array.isArray(obj.dialogue)
      ? obj.dialogue
          .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
          .map((d) => ({
            speaker: typeof d.speaker === 'string' ? d.speaker : undefined,
            line: typeof d.line === 'string' ? d.line : undefined,
            time: typeof d.time === 'string' ? d.time : undefined
          }))
      : undefined;

    const characters: ParsedSceneCharacter[] | undefined = Array.isArray(obj.characters)
      ? obj.characters
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .map((c) => ({
            id: String(c.id || c.name || '').trim(),
            name: String(c.name || c.id || '').trim(),
            descriptor: typeof c.descriptor === 'string' ? c.descriptor : undefined,
            anatomy: typeof c.anatomy === 'string' ? c.anatomy : undefined,
            scale: typeof c.scale === 'string' ? c.scale : undefined,
            expression: typeof c.expression === 'string' ? c.expression : undefined,
            action: typeof c.action === 'string' ? c.action : undefined
          }))
          .filter((c) => Boolean(c.id))
      : undefined;

    const environment =
      typeof obj.environment === 'string' && obj.environment.trim() ? obj.environment.trim() : undefined;
    const style =
      typeof obj.style === 'string' && obj.style.trim() ? obj.style.trim() : undefined;

    const camObj =
      obj.camera && typeof obj.camera === 'object' ? (obj.camera as Record<string, unknown>) : undefined;
    const camera: ParsedSceneCamera | undefined = camObj
      ? {
          movement: typeof camObj.movement === 'string' ? camObj.movement : undefined,
          speed: typeof camObj.speed === 'string' ? camObj.speed : undefined,
          stabilization: typeof camObj.stabilization === 'string' ? camObj.stabilization : undefined
        }
      : undefined;

    const timeline: ParsedSceneTimelineBeat[] | undefined = Array.isArray(obj.timeline)
      ? obj.timeline
          .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
          .map((t) => ({
            time: typeof t.time === 'string' ? t.time : undefined,
            beat: typeof t.beat === 'string' ? t.beat : undefined
          }))
      : undefined;

    const referenceIds = Array.isArray(obj.reference_ids)
      ? obj.reference_ids.map((r) => String(r || '').trim()).filter(Boolean).slice(0, 3)
      : undefined;

    const rawCont = obj.continuity_from_scene ?? obj.continuity_from ?? obj.continuityFromScene;
    const continuityFromScene =
      typeof rawCont === 'number' && Number.isFinite(rawCont) && rawCont >= 1
        ? Math.round(rawCont)
        : typeof rawCont === 'string' && /^\d+$/.test(rawCont.trim())
          ? Number(rawCont.trim())
          : undefined;

    scenes.push({
      sceneNumber,
      shotId,
      title,
      prompt: rawPrompt,
      durationSeconds,
      resolution,
      aspectRatio,
      model,
      subMode,
      editorialSeconds,
      postMusic,
      negative,
      dialogue,
      characters,
      environment,
      style,
      camera,
      timeline,
      referenceIds,
      continuityFromScene
    });
  }

  return { scenes, explicitAssets };
}

function parseFlowTxtScript(rawContent: string): ParsedSceneItem[] {
  const scenes: ParsedSceneItem[] = [];
  const headingRegex = /^#{1,4}\s*Scene\s+(\d+)\s*[:\-–—.]?\s*(.*)$/gim;
  const matches = Array.from(rawContent.matchAll(headingRegex));

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const startIdx = (m.index ?? 0) + m[0].length;
    const endIdx = i + 1 < matches.length ? (matches[i + 1].index ?? rawContent.length) : rawContent.length;
    const body = sanitizeVideoPrompt(rawContent.slice(startIdx, endIdx));
    if (!body) continue;

    const sceneNumber = Math.max(1, parseInt(m[1], 10));
    const shotId = String(sceneNumber).padStart(2, '0');
    let rawTitle = (m[2] || '').trim();
    let durationSeconds = DURATION_RANGE.default;

    const durMatch = rawTitle.match(/\(\s*(\d+(?:\.\d+)?)\s*s\s*\)\s*$/i);
    if (durMatch) {
      durationSeconds = normalizeDurationSeconds(parseFloat(durMatch[1]));
      rawTitle = rawTitle.slice(0, durMatch.index).trim();
    }

    const title = rawTitle || `Scene ${shotId}`;
    const aspectRatio = inferAspectFromText(body);

    scenes.push({
      sceneNumber,
      shotId,
      title,
      prompt: body,
      durationSeconds,
      aspectRatio
    });
  }

  return scenes;
}

function parsePlainLinesScript(rawContent: string): ParsedSceneItem[] {
  const lines = rawContent
    .split(/\r?\n/)
    .map((l) => sanitizeVideoPrompt(l))
    .filter(Boolean);

  return lines.map((prompt, idx) => {
    const sceneNumber = idx + 1;
    const shotId = String(sceneNumber).padStart(2, '0');
    return {
      sceneNumber,
      shotId,
      title: `Scene ${shotId}`,
      prompt,
      durationSeconds: DURATION_RANGE.default,
      aspectRatio: inferAspectFromText(prompt)
    };
  });
}

export function parseProjectScript(rawContent: string, filename?: string): ParsedScriptResult {
  const normalized = String(rawContent || '').replace(/^\uFEFF/, '');
  const warnings: string[] = [];
  const meta = inferProjectMeta(normalized, filename);

  let format: ScriptSourceFormat = 'plain_lines';
  let scenes: ParsedSceneItem[] = [];
  let explicitAssets: ParsedAssetItem[] = [];

  if (/```json\s*\r?\n[\s\S]*?(?:"prompt"|"assets")\s*:/i.test(normalized)) {
    format = 'phase4_json';
    const parsed = parsePhase4JsonScript(normalized, warnings);
    scenes = parsed.scenes;
    explicitAssets = parsed.explicitAssets;
  } else if (/^#{1,4}\s*Scene\s+\d+\b/im.test(normalized)) {
    format = 'flow_txt';
    scenes = parseFlowTxtScript(normalized);
  } else {
    format = 'plain_lines';
    scenes = parsePlainLinesScript(normalized);
  }

  scenes.sort((a, b) => a.sceneNumber - b.sceneNumber);

  const { assets, enrichedScenes } = extractVisualBibleFromScenes(scenes, explicitAssets);

  const firstWithRatio = enrichedScenes.find((s) => s.aspectRatio);
  const firstWithRes = enrichedScenes.find((s) => s.resolution);
  const firstWithModel = enrichedScenes.find((s) => s.model);

  return {
    format,
    suggestedCode: meta.suggestedCode,
    suggestedName: meta.suggestedName,
    defaultAspectRatio: firstWithRatio?.aspectRatio,
    defaultResolution: firstWithRes?.resolution,
    defaultModel: firstWithModel?.model,
    scenes: enrichedScenes,
    assets,
    warnings
  };
}
