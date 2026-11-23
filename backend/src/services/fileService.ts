import fs from 'fs';
import path from 'path';
import { env } from '../config/env';

/**
 * Resolves a stored upload filename strictly inside `env.uploadsDir`.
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
