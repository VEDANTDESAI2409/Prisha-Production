import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SnapshotSqliteClient } from './snapshot';

export interface MigrationStorage {
  has(key: string): Promise<boolean>;
  put(key: string, sourcePath: string): Promise<void>;
  sha256(key: string): Promise<string | null>;
}

export class FilesystemMigrationStorage implements MigrationStorage {
  private readonly root: string;
  constructor(root: string) { const resolved = path.resolve(root); mkdirSync(resolved, { recursive: true }); this.root = realpathSync(resolved); }

  private resolveKey(key: string): string {
    const normalized = key.replace(/\\/g, '/');
    if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Unsafe migration file key.');
    const target = path.resolve(this.root, ...normalized.split('/'));
    if (!target.startsWith(`${this.root}${path.sep}`)) throw new Error('Unsafe migration file key.');
    let current = this.root;
    for (const segment of normalized.split('/')) {
      current = path.join(current, segment);
      try { if (lstatSync(current).isSymbolicLink()) throw new Error('Symbolic links are not allowed in migration storage.'); } catch (error) { if (error instanceof Error && error.message === 'Symbolic links are not allowed in migration storage.') throw error; }
    }
    return target;
  }

  async has(key: string): Promise<boolean> {
    const target = this.resolveKey(key);
    try { await stat(target); return true; } catch { return false; }
  }

  async put(key: string, sourcePath: string): Promise<void> {
    const target = this.resolveKey(key);
    await mkdir(path.dirname(target), { recursive: true });
    const realParent = realpathSync(path.dirname(target));
    if (!realParent.startsWith(`${this.root}${path.sep}`) && realParent !== this.root) throw new Error('Destination storage path escapes its root.');
    const sourceStat = await stat(sourcePath);
    if (!sourceStat.isFile()) throw new Error('Source upload is not a regular file.');
    try {
      await copyFile(sourcePath, target, 1);
    } catch (error) {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST')) throw error;
      if (await this.sha256(key) !== await hashFile(sourcePath)) throw new Error('Destination file already exists with different contents.');
    }
  }

  async sha256(key: string): Promise<string | null> {
    const target = this.resolveKey(key);
    try { return hashBuffer(await readFile(target)); } catch { return null; }
  }
}

export interface FileMigrationEntry { key: string; sourceSha256: string | null; destinationSha256: string | null; referencedBy: string[]; status: 'COPIED' | 'ALREADY_PRESENT' | 'MISSING_SOURCE' | 'HASH_MISMATCH' | 'ORPHAN' }
export interface FileMigrationReport { formatVersion: 1; createdAt: string; sourceRootName: string; destinationRootName: string; status: 'PASS' | 'FAILED'; entries: FileMigrationEntry[]; missingMetadataFiles: string[]; orphanFiles: string[]; totalBytes: number }

function hashBuffer(buffer: Buffer): string { return createHash('sha256').update(buffer).digest('hex'); }
async function hashFile(filename: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => { const input = createReadStream(filename); input.on('data', chunk => hash.update(chunk)); input.on('error', reject); input.on('end', resolve); });
  return hash.digest('hex');
}
function safeSourcePath(root: string, key: string): string | null {
  const normalized = key.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.split('/').some(part => !part || part === '.' || part === '..')) return null;
  const realRoot = realpathSync(root);
  const target = path.resolve(root, ...normalized.split('/'));
  if (!target.startsWith(`${path.resolve(root)}${path.sep}`) || !existsSync(target)) return null;
  try { const realTarget = realpathSync(target); return realTarget.startsWith(`${realRoot}${path.sep}`) && statSync(realTarget).isFile() ? realTarget : null; } catch { return null; }
}
function walkFiles(root: string, relative = ''): string[] {
  return readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap(entry => {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    return entry.isDirectory() ? walkFiles(root, name) : entry.isFile() ? [name] : [];
  });
}

export async function migratePhysicalUploads(sourceRoot: string, storage: MigrationStorage, sourceDb: SnapshotSqliteClient, destinationRootName = 'configured-storage'): Promise<FileMigrationReport> {
  const root = path.resolve(sourceRoot);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error('Configured upload source directory does not exist.');
  const metadata = new Map<string, Set<string>>();
  const [attachments, expenses] = await Promise.all([
    sourceDb.execute('SELECT id, storage_path FROM order_attachments'),
    sourceDb.execute('SELECT id, receipt_path FROM expenses WHERE receipt_path IS NOT NULL'),
  ]);
  for (const row of attachments.rows) {
    const key = String(row.storage_path ?? '');
    if (!metadata.has(key)) metadata.set(key, new Set());
    metadata.get(key)?.add(`order_attachments:${String(row.id)}`);
  }
  for (const row of expenses.rows) {
    const key = String(row.receipt_path ?? '');
    if (!metadata.has(key)) metadata.set(key, new Set());
    metadata.get(key)?.add(`expenses:${String(row.id)}`);
  }
  const existingFiles = new Set(walkFiles(root));
  const entries: FileMigrationEntry[] = [];
  const missingMetadataFiles: string[] = [];
  let totalBytes = 0;
  for (const [key, references] of metadata) {
    const sourcePath = safeSourcePath(root, key);
    if (!sourcePath) {
      missingMetadataFiles.push(key);
      entries.push({ key, sourceSha256: null, destinationSha256: null, referencedBy: [...references], status: 'MISSING_SOURCE' });
      continue;
    }
    existingFiles.delete(key.replace(/\\/g, '/'));
    const sourceSha256 = await hashFile(sourcePath);
    totalBytes += (await stat(sourcePath)).size;
    const wasPresent = await storage.has(key);
    await storage.put(key, sourcePath);
    const destinationSha256 = await storage.sha256(key);
    entries.push({ key, sourceSha256, destinationSha256, referencedBy: [...references], status: sourceSha256 !== destinationSha256 ? 'HASH_MISMATCH' : wasPresent ? 'ALREADY_PRESENT' : 'COPIED' });
  }
  const orphanFiles: string[] = [];
  for (const key of existingFiles) {
    const sourcePath = safeSourcePath(root, key);
    if (!sourcePath) continue;
    const sourceSha256 = await hashFile(sourcePath);
    totalBytes += (await stat(sourcePath)).size;
    const wasPresent = await storage.has(key);
    await storage.put(key, sourcePath);
    const destinationSha256 = await storage.sha256(key);
    orphanFiles.push(key);
    entries.push({ key, sourceSha256, destinationSha256, referencedBy: [], status: sourceSha256 !== destinationSha256 ? 'HASH_MISMATCH' : 'ORPHAN' });
    if (wasPresent && sourceSha256 === destinationSha256) entries[entries.length - 1].status = 'ORPHAN';
  }
  const status = missingMetadataFiles.length === 0 && entries.every(entry => entry.status !== 'MISSING_SOURCE' && entry.status !== 'HASH_MISMATCH') ? 'PASS' : 'FAILED';
  return { formatVersion: 1, createdAt: new Date().toISOString(), sourceRootName: path.basename(root), destinationRootName, status, entries, missingMetadataFiles, orphanFiles, totalBytes };
}

export function fileMigrationReportMarkdown(report: FileMigrationReport): string {
  const lines = ['# Physical Upload Migration Report', '', `- Status: **${report.status}**`, `- Files inspected: ${report.entries.length}`, `- Referenced metadata without a file: ${report.missingMetadataFiles.length}`, `- Orphan files copied for preservation: ${report.orphanFiles.length}`, `- Bytes inventoried: ${report.totalBytes}`, '', '| File key | Source SHA-256 | Destination SHA-256 | Status |', '| --- | --- | --- | --- |'];
  for (const entry of report.entries) lines.push(`| ${entry.key} | ${entry.sourceSha256 ?? 'missing'} | ${entry.destinationSha256 ?? 'missing'} | ${entry.status} |`);
  return `${lines.join('\n')}\n`;
}
