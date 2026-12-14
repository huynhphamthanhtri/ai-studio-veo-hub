import { createWriteStream, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface Mp4Metadata {
  valid: boolean;
  fileSizeBytes: number;
  durationSeconds?: number;
  width?: number;
  height?: number;
  majorBrand?: string;
}

interface BoxHeader {
  type: string;
  size: number;
  headerSize: number;
  dataStart: number;
  boxEnd: number;
}

function readBoxHeader(buf: Buffer, offset: number, limit: number): BoxHeader | null {
  if (offset + 8 > limit) return null;
  const rawSize = buf.readUInt32BE(offset);
  const type = buf.toString('ascii', offset + 4, offset + 8);
  let size = rawSize;
  let headerSize = 8;

  if (rawSize === 1) {
    if (offset + 16 > limit) return null;
    const bigSize = Number(buf.readBigUInt64BE(offset + 8));
    size = bigSize;
    headerSize = 16;
  } else if (rawSize === 0) {
    size = limit - offset;
  }

  if (size < headerSize) return null;
  const boxEnd = Math.min(limit, offset + size);
  return {
    type,
    size,
    headerSize,
    dataStart: offset + headerSize,
    boxEnd
  };
}

function parseMvhd(buf: Buffer, start: number, end: number): number | undefined {
  if (start + 20 > end) return undefined;
  const version = buf.readUInt8(start);
  if (version === 0) {
    if (start + 20 > end) return undefined;
    const timescale = buf.readUInt32BE(start + 12);
    const duration = buf.readUInt32BE(start + 16);
    if (timescale > 0 && duration > 0) {
      return Number((duration / timescale).toFixed(3));
    }
  } else if (version === 1) {
    if (start + 32 > end) return undefined;
    const timescale = buf.readUInt32BE(start + 20);
    const duration = Number(buf.readBigUInt64BE(start + 24));
    if (timescale > 0 && duration > 0) {
      return Number((duration / timescale).toFixed(3));
    }
  }
  return undefined;
}

function parseTkhd(buf: Buffer, start: number, end: number): { width: number; height: number } | null {
  if (start + 4 > end) return null;
  const version = buf.readUInt8(start);
  // In tkhd: version 0 has 84 bytes up to height (width @ +76, height @ +80)
  // version 1 has 96 bytes up to height (width @ +88, height @ +92)
  const widthOffset = version === 1 ? start + 88 : start + 76;
  const heightOffset = widthOffset + 4;
  if (heightOffset + 4 > end) return null;

  const widthFixed = buf.readUInt32BE(widthOffset);
  const heightFixed = buf.readUInt32BE(heightOffset);
  const width = Math.round(widthFixed / 65536);
  const height = Math.round(heightFixed / 65536);

  if (width > 0 && height > 0) {
    return { width, height };
  }
  return null;
}

function parseMoovBuffer(buf: Buffer): {
  durationSeconds?: number;
  width?: number;
  height?: number;
} {
  let durationSeconds: number | undefined;
  let width: number | undefined;
  let height: number | undefined;

  let offset = 0;
  const limit = buf.length;
  while (offset + 8 <= limit) {
    const box = readBoxHeader(buf, offset, limit);
    if (!box) break;

    if (box.type === 'mvhd') {
      durationSeconds = parseMvhd(buf, box.dataStart, box.boxEnd);
    } else if (box.type === 'trak' && (!width || !height)) {
      let trakOffset = box.dataStart;
      while (trakOffset + 8 <= box.boxEnd) {
        const sub = readBoxHeader(buf, trakOffset, box.boxEnd);
        if (!sub) break;
        if (sub.type === 'tkhd') {
          const dims = parseTkhd(buf, sub.dataStart, sub.boxEnd);
          if (dims) {
            width = dims.width;
            height = dims.height;
          }
        }
        if (sub.boxEnd <= trakOffset) break;
        trakOffset = sub.boxEnd;
      }
    }

    if (box.boxEnd <= offset) break;
    offset = box.boxEnd;
  }

  return { durationSeconds, width, height };
}

/**
 * Pure Node.js MP4 box parser (reads ftyp, mvhd duration, tkhd width/height without ffmpeg).
 */
export async function readMp4Metadata(mp4Path: string): Promise<Mp4Metadata> {
  const fileStat = await stat(mp4Path);
  const fileSizeBytes = fileStat.size;
  if (fileSizeBytes < 24) {
    return { valid: false, fileSizeBytes };
  }

  const handle = await open(mp4Path, 'r');
  try {
    const head = Buffer.alloc(64);
    const { bytesRead } = await handle.read(head, 0, 64, 0);
    if (bytesRead < 12) {
      return { valid: false, fileSizeBytes };
    }

    const firstBoxType = head.toString('ascii', 4, 8);
    if (firstBoxType !== 'ftyp') {
      return { valid: false, fileSizeBytes };
    }
    const majorBrand = head.toString('ascii', 8, 12);

    let offset = 0;
    let durationSeconds: number | undefined;
    let width: number | undefined;
    let height: number | undefined;
    const headerBuf = Buffer.alloc(16);

    while (offset + 8 <= fileSizeBytes) {
      const { bytesRead: hRead } = await handle.read(headerBuf, 0, 16, offset);
      if (hRead < 8) break;
      const box = readBoxHeader(headerBuf, 0, fileSizeBytes - offset);
      if (!box) break;

      const absDataStart = offset + box.headerSize;
      const absBoxEnd = Math.min(fileSizeBytes, offset + box.size);

      if (box.type === 'moov') {
        const moovLen = Math.min(absBoxEnd - absDataStart, 16 * 1024 * 1024);
        if (moovLen > 0) {
          const moovBuf = Buffer.alloc(moovLen);
          await handle.read(moovBuf, 0, moovLen, absDataStart);
          const parsed = parseMoovBuffer(moovBuf);
          durationSeconds = parsed.durationSeconds;
          width = parsed.width;
          height = parsed.height;
        }
        break;
      }

      if (absBoxEnd <= offset) break;
      offset = absBoxEnd;
    }

    return {
      valid: true,
      fileSizeBytes,
      durationSeconds,
      width,
      height,
      majorBrand
    };
  } finally {
    await handle.close();
  }
}

export function sanitizeVideoPrompt(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function downloadVideoToFile(
  url: string,
  destPath: string,
  headers?: Record<string, string>
): Promise<{ fileSizeBytes: number; contentType: string }> {
  const dir = path.dirname(destPath);
  mkdirSync(dir, { recursive: true });
  const partPath = `${destPath}.part`;

  const res = await fetch(url, {
    headers: {
      Accept: 'video/mp4,video/*,*/*;q=0.8',
      ...headers
    }
  });

  if (!res.ok) {
    throw new Error(`Không tải được video từ URL (HTTP ${res.status} ${res.statusText})`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('text/html') || contentType.includes('application/json')) {
    throw new Error(`URL trả về nội dung không phải video (${contentType})`);
  }

  if (!res.body) {
    throw new Error('Response không có body stream để lưu video.');
  }

  try {
    const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
    await pipeline(nodeStream, createWriteStream(partPath));
    const st = await stat(partPath);
    if (st.size < 10 * 1024) {
      throw new Error(`File video tải về quá nhỏ (${st.size} bytes), có thể link đã hết hạn.`);
    }
    renameSync(partPath, destPath);
    return {
      fileSizeBytes: st.size,
      contentType
    };
  } catch (err) {
    try {
      unlinkSync(partPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}
