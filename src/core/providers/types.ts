import type {
  AspectRatio,
  FlowSubMode,
  OutputsCount,
  ProviderId,
  VeoModelId,
  VideoResolution
} from '../config.js';
import type { ExtensionBridge } from '../extensionBridge.js';

export type VeoErrorCode =
  | 'NEED_LOGIN'
  | 'QUOTA_EXHAUSTED'
  | 'RATE_LIMITED'
  | 'POLICY_VIOLATION'
  | 'REGION_BLOCKED'
  | 'UI_SELECTOR_MISMATCH'
  | 'EXTENSION_DISCONNECTED'
  | 'CANCELLED'
  | 'TIMEOUT'
  | 'UNKNOWN';

export class VeoProviderError extends Error {
  readonly code: VeoErrorCode;
  readonly retryableOnAnotherAccount: boolean;

  constructor(message: string, code: VeoErrorCode = 'UNKNOWN') {
    super(message);
    this.name = 'VeoProviderError';
    this.code = code;
    this.retryableOnAnotherAccount =
      code !== 'POLICY_VIOLATION' &&
      code !== 'UI_SELECTOR_MISMATCH' &&
      code !== 'CANCELLED';
  }
}

export interface ProviderExecutionContext {
  accountId: string;
  bridge: ExtensionBridge;
}

export interface FlowReferenceMedia {
  url: string;
  filename: string;
}

export interface VeoGenerateParams {
  jobId: string;
  prompt: string;
  model: VeoModelId;
  aspectRatio: AspectRatio;
  resolution: VideoResolution;
  durationSeconds: number;
  outputsCount: OutputsCount;
  subMode: FlowSubMode;
  timeoutMs: number;
  uploadUrl?: string;
  referenceImages?: FlowReferenceMedia[];
  startFrameImage?: FlowReferenceMedia;
}

export interface VeoGenerateImageParams {
  jobId: string;
  prompt: string;
  aspectRatio: '1:1' | '9:16' | '16:9';
  baseImage?: FlowReferenceMedia;
  timeoutMs: number;
}

export interface VeoGenerateImageOutcome {
  imageUrl: string;
  imageUrls?: string[];
  estimatedCost?: number;
  detectedCredits?: number;
}

export interface VeoGenerateOutcome {
  videoUrl: string;
  videoUrls?: string[];
  source?: string;
  estimatedCost?: number;
  detectedCredits?: number;
  pageUrl?: string;
}

export interface ProviderHealthResult {
  status: 'ACTIVE' | 'NEED_LOGIN' | 'REGION_BLOCKED' | 'DISABLED';
  email: string | null;
  credits?: number | null;
  planTier?: string | null;
  message: string;
}

export interface VeoProvider {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly entryUrl: string;
  generateTextToVideo(
    ctx: ProviderExecutionContext,
    params: VeoGenerateParams
  ): Promise<VeoGenerateOutcome>;
  generateImage?(
    ctx: ProviderExecutionContext,
    params: VeoGenerateImageParams
  ): Promise<VeoGenerateImageOutcome>;
  checkHealth(ctx: ProviderExecutionContext): Promise<ProviderHealthResult>;
  inspectPage(
    ctx: ProviderExecutionContext,
    options?: { openSettings?: boolean; clickLatestVideo?: boolean; probeVisualModes?: boolean }
  ): Promise<Record<string, unknown>>;
}
