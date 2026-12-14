import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  ASPECT_RATIOS,
  DURATION_RANGE,
  FLOW_SUBMODES,
  OUTPUTS_COUNTS,
  SERVER_BASE_URL,
  SERVER_HOST,
  VEO_MODELS,
  VIDEO_RESOLUTIONS
} from '../core/config.js';
import { startHubServer, type HubServerInstance } from '../server/app.js';

let embeddedHub: HubServerInstance | null = null;
let embeddedBootPromise: Promise<HubServerInstance> | null = null;

async function getEmbeddedHub(): Promise<HubServerInstance> {
  if (embeddedHub) return embeddedHub;
  if (!embeddedBootPromise) {
    embeddedBootPromise = startHubServer({ port: 0, host: SERVER_HOST }).then((hub) => {
      embeddedHub = hub;
      return hub;
    });
  }
  return await embeddedBootPromise;
}

async function resolveTargetBaseUrl(): Promise<{ baseUrl: string; mode: 'hub' | 'embedded' }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`${SERVER_BASE_URL}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      return { baseUrl: SERVER_BASE_URL, mode: 'hub' };
    }
  } catch {
    // Hub not running -> fall back to embedded hub
  }
  const hub = await getEmbeddedHub();
  return { baseUrl: hub.baseUrl, mode: 'embedded' };
}

async function callApi<T>(endpoint: string, options?: RequestInit): Promise<T & { _mode: string }> {
  const { baseUrl, mode } = await resolveTargetBaseUrl();
  const res = await fetch(`${baseUrl}${endpoint}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return { ...data, _mode: mode };
}

const MODEL_ENUM = [
  'auto',
  'omni-1.2-flash',
  'veo3.1-lite',
  'omni-1.2-quality',
  'veo3-fast',
  'veo3-quality',
  'veo2-fast',
  'veo2-quality'
] as const;

const server = new McpServer({
  name: 'ai-studio-veo-hub',
  version: '1.0.0'
});

// Tool 1: Generate a single Veo video from text prompt
server.tool(
  'veo_generate',
  'Generate MP4 video(s) from a text prompt using Google Flow (Omni 1.2 / Veo 3 / Veo 2) across managed multi-account Chrome Extension workers.',
  {
    prompt: z.string().min(1).describe('Detailed visual & camera prompt for text-to-video'),
    aspect_ratio: z
      .enum(['16:9', '9:16'])
      .optional()
      .default('16:9')
      .describe('Video aspect ratio: 16:9 (landscape) or 9:16 (portrait/shorts)'),
    model: z
      .enum(MODEL_ENUM)
      .optional()
      .default('auto')
      .describe('Model tier (default auto -> prefers Omni 1.2 Flash / Fast to conserve credits)'),
    resolution: z
      .enum(['360p', '720p', '1080p'])
      .optional()
      .default('360p')
      .describe('Output resolution: 360p (cheapest), 720p (HD), or 1080p'),
    duration_seconds: z
      .number()
      .int()
      .min(DURATION_RANGE.min)
      .max(DURATION_RANGE.max)
      .optional()
      .default(DURATION_RANGE.default)
      .describe('Target video duration in seconds (default 8s)'),
    outputs_count: z
      .number()
      .int()
      .min(1)
      .max(4)
      .optional()
      .default(1)
      .describe('Number of video variations per prompt (x1..x4, default 1 to save credits)'),
    sub_mode: z
      .enum(['frames', 'ingredients'])
      .optional()
      .default('frames')
      .describe('Google Flow sub-mode: frames (Khung hình) or ingredients (Thành phần)'),
    output_path: z
      .string()
      .optional()
      .describe('Optional absolute .mp4 path to save output. Defaults to configured Veo outputs directory.'),
    account_id: z
      .string()
      .optional()
      .describe('Optional specific Google account ID; omit for automatic round-robin & quota failover'),
    project_id: z
      .string()
      .optional()
      .describe('Optional Project ID to organize the clip inside the project folder and track scene takes'),
    scene_id: z.string().optional().describe('Optional Scene ID inside project_id'),
    scene_number: z
      .number()
      .int()
      .min(1)
      .max(999)
      .optional()
      .describe('Optional 1-based scene number (e.g. 1 -> S01_...) for assembly ordering'),
    scene_title: z.string().max(120).optional().describe('Optional short scene title for filename'),
    wait: z
      .boolean()
      .optional()
      .default(true)
      .describe('Wait for MP4 completion (true) or return jobId immediately (false) for polling via veo_job_status'),
    timeout_seconds: z
      .number()
      .int()
      .min(30)
      .max(600)
      .optional()
      .default(240)
      .describe('Max seconds to wait for render when wait=true (default 240s)')
  },
  async ({
    prompt,
    aspect_ratio,
    model,
    resolution,
    duration_seconds,
    outputs_count,
    sub_mode,
    output_path,
    account_id,
    project_id,
    scene_id,
    scene_number,
    scene_title,
    wait,
    timeout_seconds
  }) => {
    try {
      const result = await callApi<Record<string, unknown>>('/api/veo/generate', {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          aspectRatio: aspect_ratio,
          model,
          resolution,
          durationSeconds: duration_seconds,
          outputsCount: outputs_count,
          subMode: sub_mode,
          outputPath: output_path,
          accountId: account_id,
          projectId: project_id,
          sceneId: scene_id,
          sceneNumber: scene_number,
          sceneTitle: scene_title,
          wait,
          timeoutMs: timeout_seconds * 1000
        })
      });

      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        isError: wait ? result.success === false : false
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { success: false, error: err instanceof Error ? err.message : String(err) },
              null,
              2
            )
          }
        ],
        isError: true
      };
    }
  }
);

// Tool 2: Submit a parallel batch of Veo scenes
server.tool(
  'veo_submit_batch',
  'Submit multiple Veo video prompts to run in parallel across active Google accounts (async by default to avoid MCP timeouts).',
  {
    items: z
      .array(
        z.object({
          prompt: z.string().min(1).describe('Scene prompt'),
          aspect_ratio: z.enum(['16:9', '9:16']).optional().default('16:9'),
          model: z.enum(MODEL_ENUM).optional().default('auto'),
          resolution: z.enum(['360p', '720p', '1080p']).optional().default('360p'),
          duration_seconds: z.number().int().min(DURATION_RANGE.min).max(DURATION_RANGE.max).optional(),
          outputs_count: z.number().int().min(1).max(4).optional().default(1),
          output_path: z.string().optional(),
          project_id: z.string().optional(),
          scene_id: z.string().optional(),
          scene_number: z.number().int().min(1).max(999).optional(),
          scene_title: z.string().max(120).optional()
        })
      )
      .min(1)
      .max(50),
    concurrency: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe('Max parallel browser workers (capped automatically by active accounts)'),
    wait: z
      .boolean()
      .optional()
      .default(false)
      .describe('Set true only for small batches; default false returns batchId and jobIds immediately')
  },
  async ({ items, concurrency, wait }) => {
    try {
      const normalized = items.map((i) => ({
        prompt: i.prompt,
        aspectRatio: i.aspect_ratio,
        model: i.model,
        resolution: i.resolution,
        durationSeconds: i.duration_seconds,
        outputsCount: i.outputs_count,
        outputPath: i.output_path,
        projectId: i.project_id,
        sceneId: i.scene_id,
        sceneNumber: i.scene_number,
        sceneTitle: i.scene_title
      }));
      const result = await callApi<Record<string, unknown>>('/api/veo/batch', {
        method: 'POST',
        body: JSON.stringify({ items: normalized, concurrency, wait })
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              null,
              2
            )
          }
        ],
        isError: true
      };
    }
  }
);

// Tool 3: Check job or batch status
server.tool(
  'veo_job_status',
  'Check live progress (progressPercent, phaseMessage), status, and downloaded MP4 file paths for a Veo job, a batch, or recent jobs.',
  {
    job_id: z.string().optional().describe('Specific jobId returned by veo_generate'),
    batch_id: z.string().optional().describe('Specific batchId returned by veo_submit_batch'),
    limit: z.number().int().min(1).max(100).optional().default(20)
  },
  async ({ job_id, batch_id, limit }) => {
    try {
      if (job_id) {
        const data = await callApi<Record<string, unknown>>(`/api/jobs/${encodeURIComponent(job_id)}`);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }
      const qs = new URLSearchParams({ limit: String(limit) });
      if (batch_id) qs.set('batchId', batch_id);
      const data = await callApi<Record<string, unknown>>(`/api/jobs?${qs.toString()}`);
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              null,
              2
            )
          }
        ],
        isError: true
      };
    }
  }
);

// Tool 4: List Google accounts, extension status, and Flow credits
server.tool(
  'veo_list_accounts',
  'List all configured Google accounts, extension connection state, Flow credits/quotas, and parallel worker capacity.',
  {},
  async () => {
    try {
      const data = await callApi<Record<string, unknown>>('/api/accounts');
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
        isError: true
      };
    }
  }
);

// Tool 5: List supported Veo models & output options
server.tool(
  'veo_list_models',
  'List current Google Flow models, aspect ratios, resolutions, duration range, outputs count, and quota optimization tips.',
  {},
  async () => {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              activeProvider: 'google-flow',
              models: VEO_MODELS,
              aspectRatios: ASPECT_RATIOS,
              resolutions: VIDEO_RESOLUTIONS,
              durationRange: DURATION_RANGE,
              outputsCounts: OUTPUTS_COUNTS,
              subModes: FLOW_SUBMODES,
              quotaNote:
                'Default outputs_count=1 and resolution=360p conserve Flow credits; switch to 720p when rendering final hero clips.'
            },
            null,
            2
          )
        }
      ]
    };
  }
);

// Tool 6: Import a project from phase4.md, EP003-Flow.txt, or raw script content
server.tool(
  'veo_import_project',
  'Create a scene-numbered Veo project by importing a phase4.md (JSON scene blocks) or EP003-Flow.txt (### Scene XX headings) file path or raw text, optionally queueing scenes right away.',
  {
    file_path: z.string().optional().describe('Absolute path to phase4.md or EP003-Flow.txt on disk'),
    content: z.string().optional().describe('Raw Markdown/JSON/text script content (if not using file_path)'),
    code: z.string().max(32).optional().describe('Project code (e.g. EP003)'),
    name: z.string().max(140).optional().describe('Project name (e.g. The Daughter She Forgot)'),
    default_model: z.enum(MODEL_ENUM).optional(),
    default_aspect_ratio: z.enum(['16:9', '9:16']).optional(),
    default_resolution: z.enum(['360p', '720p', '1080p']).optional(),
    auto_run: z.boolean().optional().default(false).describe('Queue all imported scenes immediately'),
    override_resolution: z.enum(['360p', '720p', '1080p']).optional().describe('Optional resolution override when auto_run=true'),
    concurrency: z.number().int().min(1).max(20).optional()
  },
  async ({
    file_path,
    content,
    code,
    name,
    default_model,
    default_aspect_ratio,
    default_resolution,
    auto_run,
    override_resolution,
    concurrency
  }) => {
    try {
      const imported = await callApi<{ ok: boolean; project?: { id: string } } & Record<string, unknown>>(
        '/api/projects/import',
        {
          method: 'POST',
          body: JSON.stringify({
            filePath: file_path,
            content,
            code,
            name,
            defaultModel: default_model,
            defaultAspectRatio: default_aspect_ratio,
            defaultResolution: default_resolution
          })
        }
      );

      if (auto_run && imported.project?.id) {
        const runRes = await callApi<Record<string, unknown>>(
          `/api/projects/${encodeURIComponent(imported.project.id)}/run`,
          {
            method: 'POST',
            body: JSON.stringify({
              onlyIncomplete: true,
              overrideResolution: override_resolution,
              concurrency,
              wait: false
            })
          }
        );
        return {
          content: [{ type: 'text', text: JSON.stringify({ ...imported, runBatch: runRes }, null, 2) }]
        };
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(imported, null, 2) }]
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              null,
              2
            )
          }
        ],
        isError: true
      };
    }
  }
);

// Tool 7: List projects or inspect one project with ordered scene takes
server.tool(
  'veo_project_status',
  'List all Veo projects with completion counts, or inspect a single project with ordered scenes (S01..Snn), statuses, takes, and selected MP4 paths.',
  {
    project_id: z.string().optional().describe('Optional Project ID; omit to list all projects')
  },
  async ({ project_id }) => {
    try {
      const endpoint = project_id
        ? `/api/projects/${encodeURIComponent(project_id)}`
        : '/api/projects';
      const data = await callApi<Record<string, unknown>>(endpoint);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              null,
              2
            )
          }
        ],
        isError: true
      };
    }
  }
);

// Tool 8: Run incomplete or specified scenes inside a project
server.tool(
  'veo_run_project',
  'Render incomplete scenes (or specific scene_numbers) inside a project across active Google Flow accounts with numbered S01/S02 output filenames.',
  {
    project_id: z.string().min(1).describe('Target Project ID'),
    scene_numbers: z
      .array(z.number().int().min(1))
      .optional()
      .describe('Optional specific 1-based scene numbers (e.g. [1, 2]); omit for all incomplete scenes'),
    only_incomplete: z.boolean().optional().default(true),
    override_resolution: z.enum(['360p', '720p', '1080p']).optional(),
    override_model: z.enum(MODEL_ENUM).optional(),
    concurrency: z.number().int().min(1).max(20).optional(),
    wait: z.boolean().optional().default(false)
  },
  async ({
    project_id,
    scene_numbers,
    only_incomplete,
    override_resolution,
    override_model,
    concurrency,
    wait
  }) => {
    try {
      const data = await callApi<Record<string, unknown>>(
        `/api/projects/${encodeURIComponent(project_id)}/run`,
        {
          method: 'POST',
          body: JSON.stringify({
            sceneNumbers: scene_numbers,
            onlyIncomplete: scene_numbers && scene_numbers.length > 0 ? false : only_incomplete,
            overrideResolution: override_resolution,
            overrideModel: override_model,
            concurrency,
            wait
          })
        }
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              null,
              2
            )
          }
        ],
        isError: true
      };
    }
  }
);

// Tool 9: Manage Project Visual Bible Assets (characters, props, locations)
server.tool(
  'veo_manage_project_assets',
  'Manage Visual Bible reference assets (characters F1/G1/P1..P4, props, locations) for a project: list, auto_extract from script/scenes, upsert metadata, attach_local_image, generate_image via Google Flow Nano Banana, or delete.',
  {
    project_id: z.string().min(1).describe('Target Project ID'),
    action: z
      .enum(['list', 'auto_extract', 'upsert', 'attach_local_image', 'generate_image', 'delete'])
      .describe('Action to perform on project visual assets'),
    asset_id: z.string().optional().describe('Asset ID (e.g. F1, P1, P3, PROP_JAR, LOC_DOORWAY)'),
    kind: z.enum(['character', 'prop', 'location']).optional().default('character'),
    name: z.string().optional(),
    prompt: z.string().optional().describe('Neutral-background portrait or empty-location image generation prompt'),
    short_anchor: z.string().optional().describe('10-18 word visual anchor used in Visual-Locked video prompts'),
    base_asset_id: z.string().optional().describe('Optional parent Asset ID (e.g. P1 for P2/P3/P4 face consistency)'),
    local_file_path: z.string().optional().describe('Absolute path to local .png/.jpg/.webp file for attach_local_image'),
    aspect_ratio: z.enum(['1:1', '9:16', '16:9']).optional().describe('Aspect ratio when generating via Nano Banana'),
    script_file_path: z.string().optional().describe('Optional path to phase4.md when auto_extracting legacy projects')
  },
  async ({
    project_id,
    action,
    asset_id,
    kind,
    name,
    prompt,
    short_anchor,
    base_asset_id,
    local_file_path,
    aspect_ratio,
    script_file_path
  }) => {
    try {
      let data: Record<string, unknown>;
      const pid = encodeURIComponent(project_id);

      if (action === 'list') {
        data = await callApi(`/api/projects/${pid}/assets`);
      } else if (action === 'auto_extract') {
        data = await callApi(`/api/projects/${pid}/assets/auto-extract`, {
          method: 'POST',
          body: JSON.stringify({ filePath: script_file_path })
        });
      } else if (action === 'upsert') {
        if (!asset_id) throw new Error('asset_id là bắt buộc cho action=upsert');
        data = await callApi(`/api/projects/${pid}/assets`, {
          method: 'POST',
          body: JSON.stringify({
            id: asset_id,
            kind,
            name,
            prompt,
            shortAnchor: short_anchor,
            baseAssetId: base_asset_id
          })
        });
      } else if (action === 'attach_local_image') {
        if (!asset_id || !local_file_path) {
          throw new Error('asset_id và local_file_path là bắt buộc cho action=attach_local_image');
        }
        data = await callApi(`/api/projects/${pid}/assets/${encodeURIComponent(asset_id)}/upload`, {
          method: 'POST',
          body: JSON.stringify({ localFilePath: local_file_path })
        });
      } else if (action === 'generate_image') {
        if (!asset_id) throw new Error('asset_id là bắt buộc cho action=generate_image');
        data = await callApi(`/api/projects/${pid}/assets/${encodeURIComponent(asset_id)}/generate`, {
          method: 'POST',
          body: JSON.stringify({ aspectRatio: aspect_ratio })
        });
      } else {
        if (!asset_id) throw new Error('asset_id là bắt buộc cho action=delete');
        data = await callApi(`/api/projects/${pid}/assets/${encodeURIComponent(asset_id)}`, {
          method: 'DELETE'
        });
      }

      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              null,
              2
            )
          }
        ],
        isError: true
      };
    }
  }
);

// Tool 10: Update scene visual locking (reference_ids, continuity_from_scene, visualMode)
server.tool(
  'veo_update_scene_visuals',
  'Configure visual consistency bindings for a scene or project: assign up to 3 reference_ids (Ingredients), continuity_from_scene (FFmpeg last-frame Start Frame), or prompt optimization mode (raw | clean_t2v | visual_locked).',
  {
    project_id: z.string().min(1).describe('Target Project ID'),
    scene_number: z.number().int().min(1).optional().describe('Target 1-based scene number (omit if only setting project_visual_mode)'),
    reference_ids: z
      .array(z.string())
      .max(3)
      .optional()
      .describe('Up to 3 Asset IDs to attach via Google Flow Ingredients mode (e.g. ["F1", "P3", "LOC_DOORWAY"])'),
    continuity_from_scene: z
      .number()
      .int()
      .min(1)
      .nullable()
      .optional()
      .describe('Parent scene number whose last MP4 frame becomes this scene Start Frame (null to clear)'),
    scene_visual_mode: z.enum(['raw', 'clean_t2v', 'visual_locked']).nullable().optional(),
    project_visual_mode: z.enum(['raw', 'clean_t2v', 'visual_locked']).optional()
  },
  async ({
    project_id,
    scene_number,
    reference_ids,
    continuity_from_scene,
    scene_visual_mode,
    project_visual_mode
  }) => {
    try {
      const pid = encodeURIComponent(project_id);
      const out: Record<string, unknown> = {};

      if (project_visual_mode) {
        out.projectUpdate = await callApi(`/api/projects/${pid}`, {
          method: 'PATCH',
          body: JSON.stringify({ visualMode: project_visual_mode })
        });
      }

      if (typeof scene_number === 'number') {
        const patch: Record<string, unknown> = {};
        if (reference_ids !== undefined) patch.referenceIds = reference_ids;
        if (continuity_from_scene !== undefined) patch.continuityFromScene = continuity_from_scene;
        if (scene_visual_mode !== undefined) patch.overrideVisualMode = scene_visual_mode;
        out.sceneUpdate = await callApi(`/api/projects/${pid}/scenes/${scene_number}`, {
          method: 'PATCH',
          body: JSON.stringify(patch)
        });
      }

      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ...out }, null, 2) }] };
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              null,
              2
            )
          }
        ],
        isError: true
      };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function shutdown() {
  if (embeddedHub) {
    await embeddedHub.close();
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((err) => {
  console.error('[MCP Server] Fatal error:', err);
  process.exit(1);
});
