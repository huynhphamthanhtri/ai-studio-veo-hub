import type { ProjectAsset, ProjectScene, VideoProject, VisualPromptMode } from './projectStore.js';
import { sanitizeVideoPrompt } from './videoUtils.js';

export interface CompilePromptOptions {
  scene: ProjectScene;
  project: VideoProject;
  hasReferenceImages: boolean;
  hasStartFrame: boolean;
  modeOverride?: VisualPromptMode;
}

export interface CompiledPromptResult {
  prompt: string;
  modeUsed: VisualPromptMode;
  originalLength: number;
  compiledLength: number;
}

function fixStillStyle(text: string): string {
  return text
    .replace(/feature-film\s+still\b/gi, 'feature-film cinematography')
    .replace(/\banimated\s+still\b/gi, 'animated motion cinematography');
}

function buildRelativeScaleLine(scene: ProjectScene): string | null {
  const chars = scene.characters || [];
  if (chars.length < 2) return null;
  const parts = chars
    .filter((c) => c.scale && c.scale.trim())
    .map((c) => `${c.name} (${c.scale!.trim()})`);
  if (parts.length === 0) return null;
  return `Relative heights: ${parts.join('; ')}.`;
}

function deduplicateCleanT2V(rawPrompt: string, scene: ProjectScene): string {
  let text = fixStillStyle(rawPrompt);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const seenBodies = new Set<string>();
  const kept: string[] = [];
  const scaleLine = buildRelativeScaleLine(scene);
  let insertedScale = false;

  for (const line of lines) {
    // Detect repetitive "Blocking: X" / "End state: X" if X already appeared verbatim
    const labelMatch = line.match(/^(Blocking|End state|Action):\s*(.+)$/i);
    if (labelMatch) {
      const inner = labelMatch[2].trim().toLowerCase();
      if (seenBodies.has(inner)) {
        continue;
      }
      seenBodies.add(inner);
    } else {
      const normalized = line.replace(/^\[[^\]]+\]\s*/, '').trim().toLowerCase();
      seenBodies.add(normalized);
    }

    kept.push(line);

    // Inject relative scale right after the last character bio paragraph if not already present
    if (
      scaleLine &&
      !insertedScale &&
      /^(?:[A-Z][a-zA-Z]+\s+is\s+(?:a|an)\s+|One whole fruit|Adult stylized)/i.test(line)
    ) {
      // Check if next lines are also character bios; insert after the last one later
      insertedScale = false;
    }
  }

  if (scaleLine && !text.toLowerCase().includes('relative heights:') && !text.toLowerCase().includes('relative scale:')) {
    const envIdx = kept.findIndex(
      (l) =>
        (scene.environment && l.toLowerCase().startsWith(scene.environment.toLowerCase().slice(0, 12))) ||
        l.startsWith('Composition:')
    );
    if (envIdx > 0) {
      kept.splice(envIdx, 0, scaleLine);
    } else {
      kept.splice(Math.min(2, kept.length), 0, scaleLine);
    }
  }

  return sanitizeVideoPrompt(kept.join('\n'));
}

function trimAnchorCleanly(text: string): string {
  const clean = text.trim();
  if (clean.length < 132) return clean;
  // Saved shortAnchors from earlier imports may slice at 140 chars mid-word; trim back to last comma/space
  const lastComma = clean.lastIndexOf(',');
  if (lastComma >= 60) return clean.slice(0, lastComma).trim();
  const lastSpace = clean.lastIndexOf(' ');
  return lastSpace >= 60 ? clean.slice(0, lastSpace).trim() : clean;
}

function findAssetAnchor(charId: string, charName: string, assets: ProjectAsset[]): string {
  const exact = assets.find((a) => a.id.toLowerCase() === charId.toLowerCase());
  if (exact?.shortAnchor) return trimAnchorCleanly(exact.shortAnchor);
  const byName = assets.find((a) => a.name.toLowerCase().includes(charName.toLowerCase()));
  if (byName?.shortAnchor) return trimAnchorCleanly(byName.shortAnchor);
  return charName;
}

function buildVisualLockedPrompt(options: CompilePromptOptions): string {
  const { scene, project, hasStartFrame } = options;
  const rawLines = scene.prompt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const lockHeader = hasStartFrame
    ? 'Continue seamlessly from the attached starting frame with identical character faces, botanical anatomy, outfits, lighting, and environment.'
    : 'Strictly preserve the exact character faces, botanical fruit anatomy, outfits, props, and environment from the attached reference images.';

  // Line 0 is typically "Vertical 9:16. tight two-shot, 50mm, eye level..."
  const cameraLine = rawLines[0] ? fixStillStyle(rawLines[0]) : '';

  // Concise Characters line from Visual Bible anchors + adult marker (prevents 3D-style false minor flags) + relative scale
  const chars = scene.characters || [];
  let charSummaryLine = '';
  if (chars.length > 0) {
    let hasAdultMarker = false;
    const entries = chars.map((c) => {
      const anchor = findAssetAnchor(c.id, c.name, project.assets || []);
      const exp = c.expression ? `, ${c.expression}` : '';
      const adultMatch = /\badult\b/i.test(`${c.anatomy || ''} ${c.descriptor || ''}`);
      if (adultMatch) hasAdultMarker = true;
      return `${c.name} (${anchor}${exp})`;
    });
    const scaleLine = buildRelativeScaleLine(scene);
    const adultNote = hasAdultMarker ? ' All depicted characters are adults.' : '';
    charSummaryLine = `Characters: ${entries.join('; ')}.${adultNote}${scaleLine ? ` ${scaleLine}` : ''}`;
  }

  const hasTimeline = rawLines.some((l) => /^\[00:/i.test(l));
  const charBioNames = new Set(chars.map((c) => c.name.toLowerCase()));

  const bodyLines: string[] = [];
  for (let i = 1; i < rawLines.length; i++) {
    const line = rawLines[i];
    const lower = line.toLowerCase();

    // Skip verbose character bio lines when we have compact anchors
    if (chars.length > 0) {
      const charBioMatch = line.match(/^([A-Z][a-zA-Z]{1,24})\s+is\s+(?:a|an)\s+/);
      if (charBioMatch && charBioNames.has(charBioMatch[1].toLowerCase())) {
        continue;
      }
    }

    // Drop redundant meta lines when timeline already encodes them
    if (
      hasTimeline &&
      /^(Composition|Blocking|Eyeline|Screen direction|Emotional purpose|End state|Action):/i.test(line)
    ) {
      continue;
    }

    // Drop duplicate voice specification paragraph if dialogue line immediately follows
    if (/^[A-Z][a-zA-Z]+\s+voice:/i.test(line)) {
      continue;
    }

    if (lower.startsWith('no subtitles.')) {
      bodyLines.push('No subtitles. No on-screen text. No watermarks.');
      continue;
    }

    bodyLines.push(fixStillStyle(line));
  }

  const parts = [lockHeader, cameraLine, charSummaryLine, ...bodyLines].filter(Boolean);
  return sanitizeVideoPrompt(parts.join('\n'));
}

export function compileScenePrompt(options: CompilePromptOptions): CompiledPromptResult {
  const original = sanitizeVideoPrompt(options.scene.prompt || '');
  const requestedMode: VisualPromptMode =
    options.modeOverride ||
    options.scene.overrideVisualMode ||
    options.project.visualMode ||
    'visual_locked';

  if (requestedMode === 'raw') {
    return {
      prompt: original,
      modeUsed: 'raw',
      originalLength: original.length,
      compiledLength: original.length
    };
  }

  const hasVisualRef = options.hasReferenceImages || options.hasStartFrame;
  if (requestedMode === 'visual_locked' && hasVisualRef) {
    const compiled = buildVisualLockedPrompt(options);
    return {
      prompt: compiled,
      modeUsed: 'visual_locked',
      originalLength: original.length,
      compiledLength: compiled.length
    };
  }

  const cleaned = deduplicateCleanT2V(original, options.scene);
  return {
    prompt: cleaned,
    modeUsed: 'clean_t2v',
    originalLength: original.length,
    compiledLength: cleaned.length
  };
}
