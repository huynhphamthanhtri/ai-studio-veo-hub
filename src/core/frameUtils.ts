import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function resolveFfmpegPath(): string {
  return process.env.FFMPEG_PATH || 'ffmpeg';
}

/**
 * Extracts the final frame of an MP4 video as a high-quality PNG image
 * so the next scene in a continuous sequence can use it as Start Frame.
 */
export async function extractLastFramePng(
  mp4Path: string,
  outputPngPath: string
): Promise<{ pngPath: string; fileSizeBytes: number }> {
  const absMp4 = path.resolve(mp4Path);
  if (!existsSync(absMp4)) {
    throw new Error(`Không tìm thấy file MP4 để trích frame cuối: ${absMp4}`);
  }

  const absOut = path.resolve(outputPngPath);
  mkdirSync(path.dirname(absOut), { recursive: true });

  const ffmpegBin = resolveFfmpegPath();
  const offsets = ['-0.12', '-0.35', '-0.8'];
  let lastErr: Error | null = null;

  for (const offset of offsets) {
    try {
      await execFileAsync(
        ffmpegBin,
        [
          '-y',
          '-sseof',
          offset,
          '-i',
          absMp4,
          '-update',
          '1',
          '-frames:v',
          '1',
          '-q:v',
          '2',
          absOut
        ],
        { timeout: 25000 }
      );
      if (existsSync(absOut)) {
        const st = statSync(absOut);
        if (st.size >= 1024) {
          return { pngPath: absOut, fileSizeBytes: st.size };
        }
      }
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw new Error(
    `FFmpeg không trích được frame cuối từ ${path.basename(absMp4)}: ${lastErr?.message || 'Output PNG rỗng'}`
  );
}
