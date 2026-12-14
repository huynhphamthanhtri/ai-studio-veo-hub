import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const tempDataDir = mkdtempSync(path.join(os.tmpdir(), 'veo-hub-test-'));
process.env.AI_STUDIO_VEO_DATA_DIR = tempDataDir;

const { readMp4Metadata, sanitizeVideoPrompt } = await import('../src/core/videoUtils.js');
const {
  normalizeAspectRatio,
  normalizeDurationSeconds,
  normalizeOutputsCount,
  normalizeResolution,
  normalizeSubMode,
  normalizeVeoModel
} = await import('../src/core/config.js');
const { AccountStore } = await import('../src/core/accountStore.js');
const { LibraryStore } = await import('../src/core/libraryStore.js');
const { parseProjectScript } = await import('../src/core/scriptParser.js');
const { compileScenePrompt } = await import('../src/core/promptOptimizer.js');
const { extractLastFramePng } = await import('../src/core/frameUtils.js');
const { ProjectStore, buildSceneFilePath, getProjectOutputDir, slugifySafe } = await import(
  '../src/core/projectStore.js'
);
const { ExtensionBridge } = await import('../src/core/extensionBridge.js');
const { VeoWorkerPool } = await import('../src/core/veoWorkerPool.js');
const { compareSemver, parseGitHubSlug, checkForUpdates, getLocalAppVersionInfo, applyZipUpdate } = await import(
  '../src/core/updater.js'
);

function buildBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

function buildMinimalMp4(durationSeconds: number, width: number, height: number): Buffer {
  const ftypPayload = Buffer.from('isom\x00\x00\x02\x00isomiso2mp41', 'latin1');
  const ftyp = buildBox('ftyp', ftypPayload);

  const mvhdPayload = Buffer.alloc(100);
  mvhdPayload.writeUInt8(0, 0);
  mvhdPayload.writeUInt32BE(1000, 12);
  mvhdPayload.writeUInt32BE(Math.round(durationSeconds * 1000), 16);
  const mvhd = buildBox('mvhd', mvhdPayload);

  const tkhdPayload = Buffer.alloc(84);
  tkhdPayload.writeUInt8(0, 0);
  tkhdPayload.writeUInt32BE(width << 16, 76);
  tkhdPayload.writeUInt32BE(height << 16, 80);
  const tkhd = buildBox('tkhd', tkhdPayload);
  const trak = buildBox('trak', tkhd);

  const moov = buildBox('moov', Buffer.concat([mvhd, trak]));
  return Buffer.concat([ftyp, moov]);
}

describe('AI Studio Veo Hub Core', () => {
  afterAll(() => {
    rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('parses MP4 box metadata (ftyp, mvhd duration, tkhd dimensions)', async () => {
    const mp4Path = path.join(tempDataDir, 'sample.mp4');
    writeFileSync(mp4Path, buildMinimalMp4(8.5, 1280, 720));

    const meta = await readMp4Metadata(mp4Path);
    expect(meta.valid).toBe(true);
    expect(meta.majorBrand).toBe('isom');
    expect(meta.durationSeconds).toBe(8.5);
    expect(meta.width).toBe(1280);
    expect(meta.height).toBe(720);
  });

  it('rejects non-MP4 buffers cleanly', async () => {
    const badPath = path.join(tempDataDir, 'invalid.mp4');
    writeFileSync(badPath, Buffer.from('<html>not a video</html>', 'utf-8'));

    const meta = await readMp4Metadata(badPath);
    expect(meta.valid).toBe(false);
  });

  it('normalizes prompts, models, aspect ratios, resolution, duration, outputsCount, and subMode', () => {
    expect(sanitizeVideoPrompt('  Drone   shot\r\n\r\n\r\nover   mountains  ')).toBe(
      'Drone shot\n\nover mountains'
    );
    expect(normalizeAspectRatio('portrait')).toBe('9:16');
    expect(normalizeAspectRatio('16:9')).toBe('16:9');
    expect(normalizeVeoModel('Omni 1.2 Flash')).toBe('omni-1.2-flash');
    expect(normalizeVeoModel('Veo 3.1 - Lite')).toBe('veo3.1-lite');
    expect(normalizeVeoModel('veo 3 quality')).toBe('veo3-quality');
    expect(normalizeVeoModel('veo2-fast')).toBe('veo2-fast');
    expect(normalizeVeoModel(undefined)).toBe('auto');
    expect(normalizeResolution('720p')).toBe('720p');
    expect(normalizeResolution('1080p')).toBe('1080p');
    expect(normalizeResolution(undefined)).toBe('360p');
    expect(normalizeDurationSeconds(25)).toBe(10);
    expect(normalizeDurationSeconds(2)).toBe(3);
    expect(normalizeDurationSeconds(8)).toBe(8);
    expect(normalizeOutputsCount(3)).toBe(3);
    expect(normalizeOutputsCount(9)).toBe(4);
    expect(normalizeSubMode('Thành phần')).toBe('ingredients');
    expect(normalizeSubMode('Khung hình')).toBe('frames');
  });

  it('tracks per-provider quota exhaustion, reset, and duplicate emails in AccountStore', () => {
    const store = new AccountStore();
    const acc = store.create('Flow Test #1');
    const acc2 = store.create('Flow Test #2');
    store.update(acc.id, { status: 'ACTIVE', email: 'test@example.com' });
    store.update(acc2.id, { status: 'ACTIVE', email: 'test@example.com' });
    store.updateProviderQuota(acc.id, 'google-flow', { creditsRemaining: 500 });

    const dups = store.getDuplicateEmailMap();
    expect(dups.get('test@example.com')?.length).toBe(2);

    expect(store.getActiveAccounts('google-flow').some((a) => a.id === acc.id)).toBe(true);

    store.markQuotaExhausted(acc.id, 'google-flow', 'Out of Flow credits', 60_000);
    expect(store.get(acc.id)?.status).toBe('QUOTA_EXHAUSTED');
    expect(store.getActiveAccounts('google-flow').some((a) => a.id === acc.id)).toBe(false);

    store.resetQuota(acc.id, 'google-flow');
    expect(store.get(acc.id)?.status).toBe('ACTIVE');
    expect(store.getActiveAccounts('google-flow').some((a) => a.id === acc.id)).toBe(true);
  });

  it('manages output metadata in LibraryStore', () => {
    const library = new LibraryStore();
    const mp4Path = path.join(tempDataDir, 'clip1.mp4');
    writeFileSync(mp4Path, buildMinimalMp4(5, 1920, 1080));

    const item = library.add({
      jobId: 'job_1',
      title: 'Mountain Sunrise',
      prompt: 'Drone shot over misty mountains',
      provider: 'google-flow',
      model: 'omni-1.2-flash',
      aspectRatio: '16:9',
      mp4Path,
      filename: 'clip1.mp4',
      fileSizeBytes: 2048,
      durationSeconds: 5,
      width: 1920,
      height: 1080
    });

    expect(library.list({ search: 'misty' }).length).toBe(1);
    library.update(item.id, { favorite: true, title: 'Edited Title' });
    expect(library.list({ favoriteOnly: true })[0]?.title).toBe('Edited Title');

    expect(library.delete(item.id, true)).toBe(true);
    expect(library.list().length).toBe(0);
  });

  it('parses phase4 JSON and EP003-Flow.txt scripts accurately', () => {
    const phase4Sample = `# EP003 · The Daughter She Forgot

### Scene 01 Who Are You?

\`\`\`json
{
  "scene_number": 1,
  "shot_id": "01",
  "scene_title": "Who Are You?",
  "aspect_ratio": "9:16",
  "resolution": "720p",
  "model": "Omni Flash 1.2",
  "mode": "text-to-video",
  "duration_seconds": 4,
  "editorial_seconds": 4.0,
  "audio": { "post_music": "low suspense drone" },
  "prompt": "Vertical 9:16. Penny eases Fiona away.\\nAudio: quiet air."
}
\`\`\`

### Scene 02 Behind the Door

\`\`\`json
{
  "scene_number": 2,
  "shot_id": "02",
  "scene_title": "Behind the Door",
  "aspect_ratio": "9:16",
  "resolution": "720p",
  "model": "Omni Flash 1.2",
  "duration_seconds": 3,
  "prompt": "Vertical 9:16. Gavin peers through the doorway."
}
\`\`\`
`;
    const parsedJson = parseProjectScript(phase4Sample, 'phase4.md');
    expect(parsedJson.format).toBe('phase4_json');
    expect(parsedJson.suggestedCode).toBe('EP003');
    expect(parsedJson.suggestedName).toBe('The Daughter She Forgot');
    expect(parsedJson.scenes.length).toBe(2);
    expect(parsedJson.scenes[0].model).toBe('omni-1.2-flash');
    expect(parsedJson.scenes[0].durationSeconds).toBe(4);
    expect(parsedJson.scenes[0].postMusic).toBe('low suspense drone');
    expect(parsedJson.scenes[1].shotId).toBe('02');

    const flowTxtSample = `### Scene 01: Who Are You? (4s)\n\nVertical 9:16. Penny whispers: Who are you?\n\n### Scene 02: Behind the Door (3s)\n\nVertical 9:16. Gavin eases the jar behind the door.`;
    const parsedTxt = parseProjectScript(flowTxtSample, 'EP003-Flow.txt');
    expect(parsedTxt.format).toBe('flow_txt');
    expect(parsedTxt.suggestedCode).toBe('EP003');
    expect(parsedTxt.scenes.length).toBe(2);
    expect(parsedTxt.scenes[0].title).toBe('Who Are You?');
    expect(parsedTxt.scenes[0].durationSeconds).toBe(4);
    expect(parsedTxt.scenes[0].aspectRatio).toBe('9:16');
    expect(parsedTxt.scenes[1].durationSeconds).toBe(3);
  });

  it('manages projects, numbered scene filenames, takes, and ordered library filtering', async () => {
    expect(slugifySafe('Cảnh Đầu Tiên: Bí Ẩn')).toBe('Canh_Dau_Tien_Bi_An');
    const projects = new ProjectStore();
    const library = new LibraryStore();

    const proj = projects.create({
      code: 'EP003',
      name: 'The Daughter She Forgot',
      defaultAspectRatio: '9:16',
      defaultResolution: '720p',
      defaultModel: 'omni-1.2-flash',
      scenes: [
        { sceneNumber: 2, title: 'Behind the Door', prompt: 'Scene 2 prompt', durationSeconds: 3 },
        { sceneNumber: 1, title: 'Who Are You?', prompt: 'Scene 1 prompt', durationSeconds: 4 }
      ]
    });

    expect(proj.outputFolderName).toBe('EP003_The_Daughter_She_Forgot');
    expect(proj.scenes[0].sceneNumber).toBe(1);
    expect(proj.scenes[1].sceneNumber).toBe(2);

    const f1 = buildSceneFilePath(proj, proj.scenes[0], 1);
    expect(path.basename(f1.mp4Path)).toBe('S01_Who_Are_You_t1.mp4');
    writeFileSync(f1.mp4Path, buildMinimalMp4(4, 720, 1280));

    // Collision guard: calling with take 1 again automatically advances to t2
    const f2 = buildSceneFilePath(proj, proj.scenes[0], 1);
    expect(path.basename(f2.mp4Path)).toBe('S01_Who_Are_You_t2.mp4');
    writeFileSync(f2.mp4Path, buildMinimalMp4(4, 720, 1280));

    const lib1 = library.add({
      jobId: 'job_s1_t1',
      title: 'S01 · Who Are You? (Take 1)',
      prompt: 'Scene 1 prompt',
      provider: 'google-flow',
      model: 'omni-1.2-flash',
      aspectRatio: '9:16',
      mp4Path: f1.mp4Path,
      filename: path.basename(f1.mp4Path),
      fileSizeBytes: 1024,
      durationSeconds: 4,
      width: 720,
      height: 1280,
      projectId: proj.id,
      projectCode: proj.code,
      projectName: proj.name,
      sceneId: proj.scenes[0].id,
      sceneNumber: 1,
      sceneTitle: 'Who Are You?',
      takeNumber: 1
    });
    projects.recordSceneTake(proj.id, proj.scenes[0].id, lib1.id, true);

    // Put an untracked valid >=1KB scene file for Scene 02 in project subfolder and verify syncMissingFiles discovers it
    const subFile = path.resolve(getProjectOutputDir(proj), 'S02_Behind_the_Door_t1.mp4');
    mkdirSync(path.dirname(subFile), { recursive: true });
    writeFileSync(subFile, Buffer.concat([buildMinimalMp4(3, 720, 1280), buildBox('free', Buffer.alloc(1200))]));

    const syncRes = await library.syncMissingFiles(true);
    expect(syncRes.addedUntracked).toBeGreaterThanOrEqual(1);

    const ordered = library.list({ sortBy: 'scene_asc' });
    const s1Idx = ordered.findIndex((i) => i.sceneNumber === 1);
    const s2Idx = ordered.findIndex((i) => i.sceneNumber === 2);
    expect(s1Idx).toBeGreaterThanOrEqual(0);
    expect(s2Idx).toBeGreaterThan(s1Idx);

    // Cleanup test files inside tempDataDir
    expect(projects.delete(proj.id, true)).toBe(true);
    library.delete(lib1.id, true);
  });

  it('extracts Visual Bible assets, baseAssetId face inheritance, optimizes prompts, and extracts FFmpeg last frame', async () => {
    const sampleFixtureMd = [
      '# EP003 · The Daughter She Forgot',
      '',
      '### Scene 01 — Who Are You? (4s)',
      '```json',
      JSON.stringify({
        scene: '01',
        title: 'Who Are You?',
        duration: '4s',
        aspect_ratio: '9:16',
        environment: 'Miami, doorway at dusk',
        style: '3D animated feature-film still, high-end stylized CGI, shallow depth of field',
        characters: [
          {
            id: 'F1',
            name: 'Fiona',
            descriptor: 'Fiona is a 29-year-old stylized fig woman with dusky violet skin, dark plum curly bob with green fig leaf over left ear, sage cotton blouse.',
            anatomy: 'Adult stylized woman. Preserve botanical details.',
            scale: '1.00 baseline',
            expression: 'stunned'
          },
          {
            id: 'P3',
            name: 'Penny',
            descriptor: 'Penny is a 62-year-old stylized pomegranate woman with garnet rind skin, silver low bun topped by dried calyx, ivory linen dress, dark temples with no visible arils.',
            anatomy: 'Adult stylized woman. Preserve botanical details.',
            scale: '0.96 relative to Fiona',
            expression: 'frightened'
          }
        ],
        timeline: [
          { time: '0s-1.5s', beat: 'Fiona stands at the doorway holding her breath.' },
          { time: '1.5s-4s', beat: 'Penny steps back beside the door.' }
        ],
        dialogue: [{ speaker: 'Penny', line: 'Who are you?', time: '1.5s-3.2s' }],
        prompt: [
          'Vertical 9:16. tight two-shot, 50mm, eye level, shallow focus.',
          'Fiona is a 29-year-old stylized fig woman with dusky violet skin covered in fine fig fuzz and subtle lilac vertical streaks, large honey-brown almond eyes, dark plum curly bob with one lobed green fig leaf over her left ear, sage cotton blouse, cream high-waisted trousers and tan sandals. Adult stylized woman. Species-specific fruit color and surface texture on all exposed skin. Preserve botanical details.',
          'Penny is a 62-year-old stylized pomegranate woman with deep garnet skin textured like finely dimpled pomegranate rind, soft smile lines, silver low bun topped by dried calyx, ivory linen midi dress, burgundy flats, dark temples with no visible arils. Adult stylized woman. Species-specific fruit color and surface texture on all exposed skin. Preserve botanical details.',
          'Composition: tight two-shot with lower third clear.',
          'Blocking: Penny is rigid beside the doorway, her temples dark.',
          'Eyeline: Hold the established gaze.',
          'Screen direction: Stay on the same side of the axis.',
          'Emotional purpose: stunned.',
          'End state: Fiona lowers her hands. Penny steps back.',
          'Action: Penny steps back gently, searching Fiona face for recognition.',
          'Miami, doorway at dusk. 3D animated feature-film still, high-end stylized CGI, shallow depth of field.',
          '[00:00-00:01.5] Fiona stands at the doorway holding her breath beside the brass greenhouse door.',
          '[00:01.5-00:04] Penny steps back gently, searching Fiona face while her temples remain dark.',
          'Penny voice: 62-year-old female, General American, low warm contralto, slightly breathy, 115 wpm.',
          '[00:01.5-00:03.2] Penny saying: Who are you?',
          'No subtitles. No on-screen text. No captions, watermarks, logos or additional characters.'
        ].join('\n')
      }),
      '```',
      '',
      '### Scene 02 — Behind the Door (3s)',
      '```json',
      JSON.stringify({
        scene: '02',
        title: 'Behind the Door',
        duration: '3s',
        aspect_ratio: '9:16',
        environment: 'Miami, hall at dusk',
        style: '3D animated feature-film still, high-end stylized CGI',
        characters: [
          {
            id: 'G1',
            name: 'Gavin',
            descriptor: 'Gavin is an adult guava man with pear-shaped yellow-green rind, bent stem, fitted navy vest.',
            anatomy: 'One whole fruit forms head and torso.',
            scale: '1.08 relative to Fiona, including stem',
            expression: 'watchful'
          }
        ],
        timeline: [
          { time: '0s-3s', beat: 'Gavin lowers a sealed clear cylindrical palm-sized jar, fluted brass lid and navy ribbon, full of glowing ruby arils.' }
        ],
        prompt: 'Vertical 9:16. insert, 85mm.\nGavin is an adult guava man.\n[00:00-00:03] Gavin lowers a sealed clear cylindrical palm-sized jar, fluted brass lid and navy ribbon, full of glowing ruby arils.'
      }),
      '```',
      '',
      '### Scene 03 — Your Graduation (5s)',
      '```json',
      JSON.stringify({
        scene: '03',
        title: 'Your Graduation',
        duration: '5s',
        aspect_ratio: '9:16',
        environment: 'Miami, doorway at dusk',
        characters: [
          {
            id: 'P1',
            name: 'Penny',
            descriptor: 'Penny is a 62-year-old stylized pomegranate woman with garnet rind skin, silver bun topped by dried calyx, ivory linen dress, bright ruby arils along both temples.',
            anatomy: 'Adult stylized woman.',
            scale: '0.96 relative to Fiona'
          },
          {
            id: 'F1',
            name: 'Fiona',
            descriptor: 'Fiona is a 29-year-old stylized fig woman with dusky violet skin, sage cotton blouse.',
            anatomy: 'Adult stylized woman.',
            scale: '1.00 baseline'
          }
        ],
        prompt: 'Vertical 9:16. Two-shot at the doorway.'
      }),
      '```',
      '',
      '### Scene 04 — Morning Light (4s)',
      '```json',
      JSON.stringify({
        scene: '04',
        title: 'Morning Light',
        duration: '4s',
        aspect_ratio: '9:16',
        environment: 'Miami, greenhouse at golden hour',
        characters: [
          {
            id: 'P2',
            name: 'Penny',
            descriptor: 'Penny is a 62-year-old stylized pomegranate woman with three faint ruby arils at left temple.',
            anatomy: 'Adult stylized woman.'
          },
          {
            id: 'P4',
            name: 'Penny',
            descriptor: 'Penny is a 62-year-old stylized pomegranate woman with single ruby aril shining over heart.',
            anatomy: 'Adult stylized woman.'
          }
        ],
        prompt: 'Vertical 9:16. Morning light in the greenhouse with the glowing glass jar of ruby arils on the wooden table.'
      }),
      '```'
    ].join('\n');

    const parsed = parseProjectScript(sampleFixtureMd, 'sample-phase4.md');
    expect(parsed.assets.length).toBeGreaterThanOrEqual(7);

    const ids = new Set(parsed.assets.map((a) => a.id));
    expect(ids.has('F1')).toBe(true);
    expect(ids.has('G1')).toBe(true);
    expect(ids.has('P1')).toBe(true);
    expect(ids.has('P3')).toBe(true);
    expect(ids.has('PROP_JAR')).toBe(true);

    // P3 appeared first in Scene 01, so P1/P2/P4 inherit baseAssetId: 'P3'
    const pennyAssets = parsed.assets.filter((a) => a.id.startsWith('P') && a.kind === 'character');
    expect(pennyAssets.length).toBe(4);
    const pennyWithBase = pennyAssets.filter((a) => Boolean(a.baseAssetId));
    expect(pennyWithBase.length).toBe(3);
    for (const v of pennyWithBase) {
      expect(v.baseAssetId).toBe('P3');
    }

    // Scene 01 should auto-suggest F1, P3, LOC_DOORWAY (<= 3 refs)
    expect(parsed.scenes[0].referenceIds?.length).toBe(3);

    const projects = new ProjectStore();
    const proj = projects.create({
      code: 'EP003_OPT',
      name: 'Optimizer Test',
      assets: parsed.assets,
      scenes: [parsed.scenes[0]]
    });
    const sc = proj.scenes[0];

    const clean = compileScenePrompt({
      scene: sc,
      project: proj,
      hasReferenceImages: false,
      hasStartFrame: false,
      modeOverride: 'clean_t2v'
    });
    expect(clean.modeUsed).toBe('clean_t2v');
    expect(clean.prompt).not.toMatch(/feature-film still/i);
    expect(clean.prompt).toContain('feature-film cinematography');
    expect(clean.prompt).toContain('Relative heights:');

    const locked = compileScenePrompt({
      scene: sc,
      project: proj,
      hasReferenceImages: true,
      hasStartFrame: false,
      modeOverride: 'visual_locked'
    });
    expect(locked.modeUsed).toBe('visual_locked');
    expect(locked.prompt).toContain('attached reference images');
    expect(locked.prompt).toContain('All depicted characters are adults.');
    expect(locked.compiledLength).toBeLessThan(locked.originalLength);
    expect(locked.prompt).toContain('[00:00');
    expect(locked.prompt).toContain('Who are you?');

    expect(projects.delete(proj.id, true)).toBe(true);

    // Portable FFmpeg test using synthetic 1s MP4 inside tempDataDir if ffmpeg binary is installed
    let hasFfmpeg = false;
    try {
      execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-version'], { stdio: 'ignore', timeout: 4000 });
      hasFfmpeg = true;
    } catch {
      hasFfmpeg = false;
    }

    if (hasFfmpeg) {
      const sampleMp4 = path.join(tempDataDir, 'synthetic_sample.mp4');
      execFileSync(
        process.env.FFMPEG_PATH || 'ffmpeg',
        ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', sampleMp4],
        { stdio: 'ignore', timeout: 15000 }
      );
      const outPng = path.join(tempDataDir, 'lastframe_synthetic.png');
      const res = await extractLastFramePng(sampleMp4, outPng);
      expect(existsSync(res.pngPath)).toBe(true);
      expect(res.fileSizeBytes).toBeGreaterThan(1000);
    }
  });

  it('supports cancelling queued/active jobs and clearing failed jobs in VeoWorkerPool', async () => {
    const pool = new VeoWorkerPool();
    // Force an empty prompt failure record and a queued-then-cancelled record
    const failedRes = await pool.generate({ prompt: '   ' });
    expect(failedRes.success).toBe(false);

    const submitted = pool.submitJob({ prompt: 'A serene river at dawn' });
    const cancelled = await pool.cancelJob(submitted.jobId);
    expect(cancelled?.status).toBe('CANCELLED');

    const cleared = pool.clearFinishedJobs('failed');
    expect(cleared.removed).toBeGreaterThanOrEqual(2);
    await pool.closeAllWorkers();
  });

  describe('ExtensionBridge WebSocket RPC', () => {
    let server: http.Server;
    let bridge: ExtensionBridge;
    let port: number;

    beforeAll(async () => {
      server = http.createServer();
      bridge = new ExtensionBridge();
      bridge.attachToServer(server);
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          port = typeof addr === 'object' && addr ? addr.port : 0;
          resolve();
        });
      });
    });

    afterAll(async () => {
      bridge.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('authenticates extension token and completes RPC round-trip', async () => {
      const accountId = 'acc_ws_test';
      const token = bridge.issueToken(accountId);

      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/ws/extension?accountId=${accountId}&token=${token}`
      );

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf-8')) as {
          type: string;
          requestId?: string;
          command?: string;
        };
        if (msg.type === 'WELCOME') {
          ws.send(
            JSON.stringify({
              type: 'HELLO',
              accountId,
              token,
              version: '1.0.0',
              email: 'ws@example.com',
              credits: 1000
            })
          );
        } else if (msg.type === 'RPC_REQUEST') {
          ws.send(
            JSON.stringify({
              type: 'RPC_RESULT',
              requestId: msg.requestId,
              ok: true,
              data: { echoedCommand: msg.command, credits: 990 }
            })
          );
        }
      });

      await bridge.waitForConnection(accountId, 5000);
      expect(bridge.isConnected(accountId)).toBe(true);

      const res = await bridge.sendCommand<{ echoedCommand: string; credits: number }>(
        accountId,
        'CHECK_HEALTH',
        {},
        5000
      );
      expect(res.echoedCommand).toBe('CHECK_HEALTH');
      expect(res.credits).toBe(990);

      ws.close();
    });
  });

  it('compares SemVer versions, parses GitHub slug, and detects updates cleanly', async () => {
    expect(compareSemver('1.0.1', '1.0.0')).toBe(1);
    expect(compareSemver('v1.2.0', '1.1.9')).toBe(1);
    expect(compareSemver('v1.0.1', '1.0.1')).toBe(0);
    expect(compareSemver('1.0.0', '1.0.2')).toBe(-1);

    expect(parseGitHubSlug('https://github.com/huynhphamthanhtri/ai-studio-veo-hub.git')).toBe(
      'huynhphamthanhtri/ai-studio-veo-hub'
    );
    expect(parseGitHubSlug('git@github.com:org/repo.git')).toBe('org/repo');

    const rootDir = mkdtempSync(path.join(tempDataDir, 'upd-proj-'));
    writeFileSync(
      path.join(rootDir, 'package.json'),
      JSON.stringify({
        name: 'ai-studio-veo-hub',
        version: '1.0.0',
        repository: { url: 'https://github.com/huynhphamthanhtri/ai-studio-veo-hub.git' }
      })
    );

    const local = await getLocalAppVersionInfo(rootDir);
    expect(local.version).toBe('1.0.0');
    expect(local.gitAvailable).toBe(false);

    const mockFetchHasUpdate = (async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v1.0.1',
          name: 'v1.0.1',
          body: 'Fix Add Account modal + In-app update check',
          html_url: 'https://github.com/huynhphamthanhtri/ai-studio-veo-hub/releases/tag/v1.0.1',
          published_at: '2026-12-14T06:00:00Z'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const resUpdate = await checkForUpdates(rootDir, { fetchImpl: mockFetchHasUpdate });
    expect(resUpdate.ok).toBe(true);
    expect(resUpdate.hasUpdate).toBe(true);
    expect(resUpdate.latestVersion).toBe('1.0.1');
    expect(resUpdate.source).toBe('github-releases');

    const mockFetchFallback = (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes('/releases/latest')) {
        return new Response('Not found', { status: 404 });
      }
      return new Response(JSON.stringify({ version: '1.0.0' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as typeof fetch;

    const resSame = await checkForUpdates(rootDir, { fetchImpl: mockFetchFallback });
    expect(resSame.ok).toBe(true);
    expect(resSame.hasUpdate).toBe(false);
    expect(resSame.source).toBe('github-package');
  });

  it('applies Zero-Git ZIP update cleanly while preserving node_modules, .git, and bundled_data', async () => {
    const workDir = mkdtempSync(path.join(tempDataDir, 'zip-upd-'));
    const targetDir = path.join(workDir, 'target');
    const srcStage = path.join(workDir, 'stage');
    const topDir = path.join(srcStage, 'ai-studio-veo-hub-main');
    const fakeZip = path.join(workDir, 'main.zip');

    mkdirSync(path.join(targetDir, 'node_modules'), { recursive: true });
    mkdirSync(path.join(targetDir, '.git'), { recursive: true });
    mkdirSync(path.join(targetDir, 'bundled_data'), { recursive: true });
    writeFileSync(
      path.join(targetDir, 'package.json'),
      JSON.stringify({ name: 'ai-studio-veo-hub', version: '1.0.0' })
    );
    writeFileSync(path.join(targetDir, 'node_modules', 'keep.txt'), 'keep-nm');
    writeFileSync(path.join(targetDir, '.git', 'keep.txt'), 'keep-git');
    writeFileSync(path.join(targetDir, 'bundled_data', 'keep.txt'), 'keep-data');

    mkdirSync(path.join(topDir, 'public'), { recursive: true });
    mkdirSync(path.join(topDir, 'node_modules'), { recursive: true });
    writeFileSync(
      path.join(topDir, 'package.json'),
      JSON.stringify({ name: 'ai-studio-veo-hub', version: '1.0.2' })
    );
    writeFileSync(path.join(topDir, 'public', 'updated.txt'), 'hello-v1.0.2');
    writeFileSync(path.join(topDir, 'node_modules', 'keep.txt'), 'should-not-overwrite');

    execFileSync('C:\\Windows\\system32\\tar.exe', ['-a', '-c', '-f', fakeZip, '-C', srcStage, 'ai-studio-veo-hub-main']);
    const zipBytes = readFileSync(fakeZip);

    const mockFetchZip = (async () =>
      new Response(zipBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/zip' }
      })) as typeof fetch;

    const applied = await applyZipUpdate(targetDir, {
      zipUrl: 'https://example.test/refs/heads/main.zip',
      fetchImpl: mockFetchZip,
      skipBuild: true
    });

    expect(applied.ok).toBe(true);
    expect(applied.method).toBe('github-zip');
    expect(applied.previousVersion).toBe('1.0.0');
    expect(applied.updatedVersion).toBe('1.0.2');
    expect(readFileSync(path.join(targetDir, 'public', 'updated.txt'), 'utf8')).toBe('hello-v1.0.2');
    expect(readFileSync(path.join(targetDir, 'node_modules', 'keep.txt'), 'utf8')).toBe('keep-nm');
    expect(readFileSync(path.join(targetDir, '.git', 'keep.txt'), 'utf8')).toBe('keep-git');
    expect(readFileSync(path.join(targetDir, 'bundled_data', 'keep.txt'), 'utf8')).toBe('keep-data');
  });
});
