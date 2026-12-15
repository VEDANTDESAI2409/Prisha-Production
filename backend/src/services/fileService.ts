import fs from 'fs';
import path from 'path';
import { env } from '../config/env';

const INLINE_SAFE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

/**
 * Resolves a legacy stored upload filename strictly inside `env.uploadsDir`.
 * Rejects any path separators, traversal segments (`..`), null bytes, or
 * symlink/canonical escapes outside `uploadsDir`.
 */
export function resolveUploadFilePath(storageName: string | null | undefined): string | null {
  const raw = String(storageName || '');
  if (!raw || raw.includes('\0') || raw.includes('/') || raw.includes('\\')) {
    return null;
  }
  const base = path.basename(raw);
  if (!base || base === '.' || base === '..' || base !== raw) {
    return null;
  }

  const uploadsRoot = path.resolve(env.uploadsDir);
  const candidate = path.resolve(uploadsRoot, base);
  if (!candidate.startsWith(uploadsRoot + path.sep)) {
    return null;
  }
  if (fs.existsSync(candidate)) {
    try {
      const realRoot = fs.realpathSync(uploadsRoot);
      const realTarget = fs.realpathSync(candidate);
      if (!realTarget.startsWith(realRoot + path.sep)) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return candidate;
}

export function removeUploadFileIfPresent(storageName: string | null | undefined): {
  removed: boolean;
  missing: boolean;
  rejectedUnsafePath: boolean;
} {
  const targetPath = resolveUploadFilePath(storageName);
  if (!targetPath) {
    return { removed: false, missing: false, rejectedUnsafePath: true };
  }
  try {
    if (!fs.existsSync(targetPath)) {
      return { removed: false, missing: true, rejectedUnsafePath: false };
    }
    const stat = fs.lstatSync(targetPath);
    if (!stat.isFile()) {
      return { removed: false, missing: false, rejectedUnsafePath: true };
    }
    fs.unlinkSync(targetPath);
    return { removed: true, missing: false, rejectedUnsafePath: false };
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return { removed: false, missing: true, rejectedUnsafePath: false };
    }
    throw err;
  }
}

export function buildSecureDownloadHeaders(options: {
  mimeType?: string | null;
  originalName?: string | null;
  storageName: string;
  forceDownload?: boolean;
}): Record<string, string> {
  const mime = options.mimeType && options.mimeType.trim() ? options.mimeType.trim() : 'application/octet-stream';
  const safeName = path
    .basename(String(options.originalName || options.storageName || 'file'))
    .replace(/[\x00-\x1f\x7f"\\/;]/g, '_')
    .trim() || 'download';

  const inlineAllowed = !options.forceDownload && INLINE_SAFE_MIME.has(mime);
  const dispositionType = inlineAllowed ? 'inline' : 'attachment';

  return {
    'Content-Type': mime,
    'Content-Disposition': `${dispositionType}; filename="${safeName}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
}
