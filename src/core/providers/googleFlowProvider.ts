import { GOOGLE_FLOW_URL, getModelInfo } from '../config.js';
import { ExtensionRpcError } from '../extensionBridge.js';
import {
  VeoProviderError,
  type ProviderExecutionContext,
  type ProviderHealthResult,
  type VeoErrorCode,
  type VeoGenerateImageOutcome,
  type VeoGenerateImageParams,
  type VeoGenerateOutcome,
  type VeoGenerateParams,
  type VeoProvider
} from './types.js';

function mapErrorCode(rawCode?: string, rawMessage?: string): VeoErrorCode {
  const code = (rawCode || '').toUpperCase();
  if (
    code === 'NEED_LOGIN' ||
    code === 'QUOTA_EXHAUSTED' ||
    code === 'RATE_LIMITED' ||
    code === 'POLICY_VIOLATION' ||
    code === 'REGION_BLOCKED' ||
    code === 'UI_SELECTOR_MISMATCH' ||
    code === 'EXTENSION_DISCONNECTED' ||
    code === 'CANCELLED' ||
    code === 'TIMEOUT'
  ) {
    return code;
  }

  const msg = (rawMessage || '').toLowerCase();
  if (msg.includes('policy') || msg.includes('unsafe') || msg.includes('chính sách')) {
    return 'POLICY_VIOLATION';
  }
  if (msg.includes('credit') || msg.includes('quota') || msg.includes('tín dụng') || msg.includes('hết lượt')) {
    return 'QUOTA_EXHAUSTED';
  }
  if (msg.includes('429') || msg.includes('rate')) {
    return 'RATE_LIMITED';
  }
  if (msg.includes('login') || msg.includes('đăng nhập')) {
    return 'NEED_LOGIN';
  }
  if (msg.includes('region') || msg.includes('khu vực') || msg.includes('waitlist')) {
    return 'REGION_BLOCKED';
  }
  return 'UNKNOWN';
}

export class GoogleFlowProvider implements VeoProvider {
  readonly id = 'google-flow' as const;
  readonly displayName = 'Google Flow (flow.google.com)';
  readonly entryUrl = GOOGLE_FLOW_URL;

  async generateTextToVideo(
    ctx: ProviderExecutionContext,
    params: VeoGenerateParams
  ): Promise<VeoGenerateOutcome> {
    const modelInfo = getModelInfo(params.model);
    try {
      const data = await ctx.bridge.sendCommand<{
        videoUrl?: string;
        videoUrls?: string[];
        source?: string;
        estimatedCost?: number | null;
        detectedCredits?: number | null;
        pageUrl?: string;
      }>(
        ctx.accountId,
        'RUN_FLOW_T2V',
        {
          jobId: params.jobId,
          prompt: params.prompt,
          aspectRatio: params.aspectRatio,
          model: params.model,
          modelHints: modelInfo.flowLabelHints,
          resolution: params.resolution,
          durationSeconds: params.durationSeconds,
          outputsCount: params.outputsCount,
          subMode: params.subMode,
          referenceImages: params.referenceImages,
          startFrameImage: params.startFrameImage,
          timeoutMs: params.timeoutMs
        },
        params.timeoutMs + 45000
      );

      const list = Array.isArray(data?.videoUrls) && data.videoUrls.length > 0
        ? data.videoUrls
        : data?.videoUrl
          ? [data.videoUrl]
          : [];

      if (list.length === 0) {
        throw new VeoProviderError(
          'Google Flow hoàn tất nhưng không thu được URL video MP4.',
          'UI_SELECTOR_MISMATCH'
        );
      }

      return {
        videoUrl: list[0],
        videoUrls: list,
        source: data?.source,
        estimatedCost: typeof data?.estimatedCost === 'number' ? data.estimatedCost : undefined,
        detectedCredits: typeof data?.detectedCredits === 'number' ? data.detectedCredits : undefined,
        pageUrl: data?.pageUrl
      };
    } catch (err) {
      if (err instanceof VeoProviderError) throw err;
      if (err instanceof ExtensionRpcError) {
        const mapped = mapErrorCode(err.code, err.message);
        throw new VeoProviderError(err.message, mapped);
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new VeoProviderError(msg, mapErrorCode(undefined, msg));
    }
  }

  async generateImage(
    ctx: ProviderExecutionContext,
    params: VeoGenerateImageParams
  ): Promise<VeoGenerateImageOutcome> {
    try {
      const data = await ctx.bridge.sendCommand<{
        imageUrl?: string;
        imageUrls?: string[];
        estimatedCost?: number | null;
        detectedCredits?: number | null;
      }>(
        ctx.accountId,
        'RUN_FLOW_T2I',
        {
          jobId: params.jobId,
          prompt: params.prompt,
          aspectRatio: params.aspectRatio,
          baseImage: params.baseImage,
          timeoutMs: params.timeoutMs
        },
        params.timeoutMs + 45000
      );

      const list =
        Array.isArray(data?.imageUrls) && data.imageUrls.length > 0
          ? data.imageUrls
          : data?.imageUrl
            ? [data.imageUrl]
            : [];

      if (list.length === 0) {
        throw new VeoProviderError(
          'Google Flow hoàn tất tạo ảnh nhưng không thu được URL ảnh.',
          'UI_SELECTOR_MISMATCH'
        );
      }

      return {
        imageUrl: list[0],
        imageUrls: list,
        estimatedCost: typeof data?.estimatedCost === 'number' ? data.estimatedCost : undefined,
        detectedCredits: typeof data?.detectedCredits === 'number' ? data.detectedCredits : undefined
      };
    } catch (err) {
      if (err instanceof VeoProviderError) throw err;
      if (err instanceof ExtensionRpcError) {
        const mapped = mapErrorCode(err.code, err.message);
        throw new VeoProviderError(err.message, mapped);
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new VeoProviderError(msg, mapErrorCode(undefined, msg));
    }
  }

  async checkHealth(ctx: ProviderExecutionContext): Promise<ProviderHealthResult> {
    const res = await ctx.bridge.sendCommand<{
      status?: string;
      email?: string | null;
      credits?: number | null;
      planTier?: string | null;
      message?: string;
    }>(ctx.accountId, 'CHECK_HEALTH', {}, 30000);

    const statusRaw = String(res?.status || 'ACTIVE').toUpperCase();
    const status: ProviderHealthResult['status'] =
      statusRaw === 'NEED_LOGIN'
        ? 'NEED_LOGIN'
        : statusRaw === 'REGION_BLOCKED'
          ? 'REGION_BLOCKED'
          : statusRaw === 'ACTIVE'
            ? 'ACTIVE'
            : 'DISABLED';

    return {
      status,
      email: res?.email || null,
      credits: typeof res?.credits === 'number' ? res.credits : null,
      planTier: res?.planTier || null,
      message: res?.message || 'Đã kiểm tra Google Flow.'
    };
  }

  async inspectPage(
    ctx: ProviderExecutionContext,
    options?: { openSettings?: boolean; clickLatestVideo?: boolean; probeVisualModes?: boolean }
  ): Promise<Record<string, unknown>> {
    return await ctx.bridge.sendCommand<Record<string, unknown>>(
      ctx.accountId,
      'INSPECT_PAGE',
      {
        openSettings: Boolean(options?.openSettings),
        clickLatestVideo: Boolean(options?.clickLatestVideo),
        probeVisualModes: Boolean(options?.probeVisualModes)
      },
      45000
    );
  }
}
