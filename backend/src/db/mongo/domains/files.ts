import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ExpenseAuditDocument, OrderAttachmentDocument, ExpenseDocument, OrderDocument } from './models';
import { defaultMongoDomainStore, MongoDomainError, type MongoDomainStore } from './common';
import { deleteGridFSFile, listGridFSFiles, PRISHA_GRIDFS_BUCKET_NAME, uploadBufferToGridFS, type GridFSFileRecord } from '../gridfs';

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const DEFAULT_ORPHAN_MIN_AGE_MS = 15 * 60 * 1000;
export const ORPHAN_CLEANUP_CONFIRMATION = 'CLEANUP_ORPHAN_GRIDFS_FILES';

const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

const DANGEROUS_EXTENSIONS = new Set([
  '.exe', '.dll', '.bat', '.cmd', '.sh', '.ps1', '.psm1', '.msi', '.msp',
  '.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx', '.php', '.py', '.rb', '.pl',
  '.jar', '.vbs', '.vbe', '.wsf', '.scr', '.com', '.pif', '.hta', '.html',
  '.htm', '.svg', '.xml',
]);

const MIME_EXTENSIONS: Record<string, { canonicalExt: string; allowedExts: Set<string> }> = {
  'image/png': { canonicalExt: '.png', allowedExts: new Set(['.png']) },
  'image/jpeg': { canonicalExt: '.jpg', allowedExts: new Set(['.jpg', '.jpeg']) },
  'image/webp': { canonicalExt: '.webp', allowedExts: new Set(['.webp']) },
  'image/gif': { canonicalExt: '.gif', allowedExts: new Set(['.gif']) },
  'application/pdf': { canonicalExt: '.pdf', allowedExts: new Set(['.pdf']) },
  'text/csv': { canonicalExt: '.csv', allowedExts: new Set(['.csv']) },
  'application/vnd.ms-excel': { canonicalExt: '.xls', allowedExts: new Set(['.xls']) },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { canonicalExt: '.xlsx', allowedExts: new Set(['.xlsx']) },
};

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(String(rawName || 'file'))
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\/\\:*?"<>|]/g, '_')
    .trim();
  const safe = base.replace(/^\.+/, '');
  return (safe || 'attachment').slice(0, 180);
}

export function resolveMongoUploadPath(storageName: string, uploadsDir: string): string | null {
  if (!storageName || storageName.includes('\0') || storageName.includes('/') || storageName.includes('\\') || path.isAbsolute(storageName) || path.basename(storageName) !== storageName || storageName === '.' || storageName === '..') return null;
  const root = path.resolve(uploadsDir);
  const candidate = path.resolve(root, storageName);
  if (!candidate.startsWith(`${root}${path.sep}`)) return null;
  if (fs.existsSync(candidate)) {
    try { const realRoot = fs.realpathSync(root); const realFile = fs.realpathSync(candidate); if (!realFile.startsWith(`${realRoot}${path.sep}`)) return null; }
    catch { return null; }
  }
  return candidate;
}

function hasDangerousSignature(buffer: Buffer): boolean {
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) return true; // PE/MZ executable
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return true; // ELF
  if (buffer.length >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21) return true; // shebang #!
  const head = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<script') || head.startsWith('<svg') || head.startsWith('<?php')) {
    return true;
  }
  return false;
}

export function detectMimeFromBuffer(buffer: Buffer, fileName: string): string | null {
  if (hasDangerousSignature(buffer)) return null;
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && /\.(xlsx)$/i.test(fileName)) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (buffer.length >= 8 && buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])) && /\.(xls)$/i.test(fileName)) return 'application/vnd.ms-excel';
  if (/\.csv$/i.test(fileName) && buffer.length > 0 && !buffer.includes(0)) {
    const text = buffer.toString('utf8');
    if (!text.includes('\ufffd')) return 'text/csv';
  }
  return null;
}

export function inspectUploadBuffer(
  buffer: Buffer,
  originalName: string,
  declaredMime: string,
  maxBytes = MAX_ATTACHMENT_BYTES
) {
  const sanitizedOriginal = sanitizeFilename(originalName);
  const ext = path.extname(sanitizedOriginal).toLowerCase();
  if (!ext || DANGEROUS_EXTENSIONS.has(ext)) {
    throw new MongoDomainError('Unsupported or unsafe attachment file extension.', 400, 'validation');
  }

  const normalizedDeclared = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;
  if (!ALLOWED_MIME.has(normalizedDeclared)) {
    throw new MongoDomainError('Unsupported attachment MIME type.', 400, 'validation');
  }
  if (!Buffer.isBuffer(buffer) || buffer.length <= 0 || buffer.length > maxBytes) {
    throw new MongoDomainError('Attachment is empty or exceeds the 10 MB limit.', 400, 'validation');
  }

  const actualMime = detectMimeFromBuffer(buffer, sanitizedOriginal);
  if (!actualMime || actualMime !== normalizedDeclared) {
    throw new MongoDomainError('Attachment content does not match its declared type.', 400, 'validation');
  }

  const rule = MIME_EXTENSIONS[actualMime];
  if (!rule || !rule.allowedExts.has(ext)) {
    throw new MongoDomainError('Attachment extension does not match verified file content.', 400, 'validation');
  }

  const storagePath = `${crypto.randomUUID()}${rule.canonicalExt}`;
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    sanitizedOriginalName: sanitizedOriginal,
    storagePath,
    mimeType: actualMime,
    sizeBytes: buffer.length,
    sha256,
  };
}

export async function inspectMongoUpload(storageName: string, declaredMime: string, uploadsDir: string, maxBytes = MAX_ATTACHMENT_BYTES) {
  const normalizedDeclared = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;
  if (!ALLOWED_MIME.has(normalizedDeclared)) throw new MongoDomainError('Unsupported attachment type.', 400, 'validation');
  const target = resolveMongoUploadPath(storageName, uploadsDir);
  if (!target) throw new MongoDomainError('Unsafe attachment path.', 400, 'validation');
  let stat: fs.Stats;
  try { stat = fs.statSync(target); } catch { throw new MongoDomainError('Attachment file does not exist.', 404, 'not_found'); }
  if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) throw new MongoDomainError('Attachment is empty or exceeds the allowed size.', 400, 'validation');
  const file = fs.readFileSync(target);
  const actualMime = detectMimeFromBuffer(file, storageName);
  if (!actualMime || actualMime !== normalizedDeclared) throw new MongoDomainError('Attachment content does not match its declared type.', 400, 'validation');
  return { storagePath: storageName, sizeBytes: stat.size, mimeType: actualMime, sha256: crypto.createHash('sha256').update(file).digest('hex') };
}

export async function uploadValidatedFileToGridFS(
  input: { buffer: Buffer; originalName: string; mimeType: string; entityType: 'ORDER_ATTACHMENT' | 'EXPENSE_RECEIPT'; entityId?: string | null; adminId?: string | null },
  store: MongoDomainStore = defaultMongoDomainStore
) {
  const inspected = inspectUploadBuffer(input.buffer, input.originalName, input.mimeType);
  const stored = await uploadBufferToGridFS(store.database(), {
    filename: inspected.storagePath,
    contentType: inspected.mimeType,
    buffer: input.buffer,
    metadata: {
      originalName: inspected.sanitizedOriginalName,
      storageKey: inspected.storagePath,
      mimeType: inspected.mimeType,
      sha256: inspected.sha256,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      uploadedByAdminId: input.adminId ?? null,
    },
  });

  return {
    fileId: stored.fileId,
    storagePath: stored.filename,
    fileName: inspected.sanitizedOriginalName,
    mimeType: inspected.mimeType,
    sizeBytes: inspected.sizeBytes,
    sha256: inspected.sha256,
  };
}

export async function deleteGridFSFileSafely(
  identifier: { fileId?: string | null; filename?: string | null },
  store: MongoDomainStore = defaultMongoDomainStore
): Promise<boolean> {
  return deleteGridFSFile(store.database(), identifier);
}

export const mongoAttachmentMetadataSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().min(1).max(120),
  sizeBytes: z.number().int().positive().max(MAX_ATTACHMENT_BYTES),
  storagePath: z.string().min(1).max(255),
  gridfsFileId: z.string().min(1).max(120).nullable().optional(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

export async function findMongoOrphanUploadNames(uploadsDir: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<string[]> {
  const referenced = new Set<string>();
  const [attachments, expenses] = await Promise.all([
    store.database().collection<OrderAttachmentDocument>('order_attachments').find({}, { projection: { storage_path: 1 } }).toArray(),
    store.database().collection<ExpenseDocument>('expenses').find({ receipt_path: { $type: 'string' } }, { projection: { receipt_path: 1 } }).toArray(),
  ]);
  for (const record of attachments) if (record.storage_path) referenced.add(record.storage_path);
  for (const record of expenses) if (record.receipt_path) referenced.add(record.receipt_path);
  if (!fs.existsSync(uploadsDir)) return [];
  return fs.readdirSync(uploadsDir, { withFileTypes: true }).filter(entry => entry.isFile() && !referenced.has(entry.name)).map(entry => entry.name).filter(name => resolveMongoUploadPath(name, uploadsDir) !== null);
}

function extractAuditReceiptReferences(rawJson: string | null | undefined, referencedIds: Set<string>, referencedNames: Set<string>): boolean {
  if (!rawJson || rawJson === 'null') return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return false;
  }
  if (parsed === null) return true;
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.receipt_gridfs_file_id === 'string' && record.receipt_gridfs_file_id) {
    referencedIds.add(record.receipt_gridfs_file_id);
  }
  if (typeof record.receipt_path === 'string' && record.receipt_path) {
    referencedNames.add(record.receipt_path);
  }
  return true;
}

export async function inspectMongoOrphanGridFSFiles(
  store: MongoDomainStore = defaultMongoDomainStore,
  options: { minAgeMs?: number; nowMs?: number } = {}
): Promise<{
  bucketName: string;
  totalGridFiles: number;
  orphans: GridFSFileRecord[];
  protectedRecent: GridFSFileRecord[];
  protectedReferencedCount: number;
}> {
  const db = store.database();
  const minAgeMs = Math.max(0, options.minAgeMs ?? DEFAULT_ORPHAN_MIN_AGE_MS);
  const nowMs = options.nowMs ?? Date.now();

  const [attachments, expenses, auditLogs, gridFiles] = await Promise.all([
    db.collection<OrderAttachmentDocument>('order_attachments').find({}, { projection: { storage_path: 1, gridfs_file_id: 1 } }).toArray(),
    db.collection<ExpenseDocument>('expenses').find({}, { projection: { receipt_path: 1, receipt_gridfs_file_id: 1 } }).toArray(),
    db.collection<ExpenseAuditDocument>('expense_audit_logs').find({}, { projection: { previous_json: 1, new_json: 1 } }).toArray(),
    listGridFSFiles(db),
  ]);

  const referencedIds = new Set<string>();
  const referencedNames = new Set<string>();
  for (const a of attachments) {
    if (a.gridfs_file_id) referencedIds.add(a.gridfs_file_id);
    if (a.storage_path) referencedNames.add(a.storage_path);
  }
  for (const e of expenses) {
    if (e.receipt_gridfs_file_id) referencedIds.add(e.receipt_gridfs_file_id);
    if (e.receipt_path) referencedNames.add(e.receipt_path);
  }
  for (const log of auditLogs) {
    if (
      !extractAuditReceiptReferences(log.previous_json, referencedIds, referencedNames) ||
      !extractAuditReceiptReferences(log.new_json, referencedIds, referencedNames)
    ) {
      // Fail closed: never classify or delete files if historical reference parsing is incomplete or corrupted.
      throw new MongoDomainError(
        'Orphan inspection aborted because an expense audit snapshot could not be verified.',
        409,
        'conflict'
      );
    }
  }

  const orphans: GridFSFileRecord[] = [];
  const protectedRecent: GridFSFileRecord[] = [];
  let protectedReferencedCount = 0;

  for (const file of gridFiles) {
    if (referencedIds.has(file.fileId) || referencedNames.has(file.filename)) {
      protectedReferencedCount += 1;
      continue;
    }
    const uploadedAtMs = Date.parse(file.uploadDate);
    if (!Number.isFinite(uploadedAtMs)) {
      protectedRecent.push(file);
      continue;
    }
    if (nowMs - uploadedAtMs < minAgeMs) {
      protectedRecent.push(file);
      continue;
    }
    orphans.push(file);
  }

  return {
    bucketName: PRISHA_GRIDFS_BUCKET_NAME,
    totalGridFiles: gridFiles.length,
    orphans,
    protectedRecent,
    protectedReferencedCount,
  };
}

export async function findMongoOrphanGridFSFiles(
  store: MongoDomainStore = defaultMongoDomainStore,
  options: { minAgeMs?: number; nowMs?: number } = {}
) {
  const inspection = await inspectMongoOrphanGridFSFiles(store, options);
  return inspection.orphans;
}

export async function cleanupMongoOrphanGridFSFiles(
  store: MongoDomainStore = defaultMongoDomainStore,
  options: { dryRun?: boolean; confirmation?: string; minAgeMs?: number; nowMs?: number } = {}
): Promise<{
  bucketName: string;
  dryRun: boolean;
  candidateCount: number;
  protectedRecentCount: number;
  deletedCount: number;
  candidates: Array<{ fileId: string; filename: string; length: number; uploadDate: string }>;
  deletedFilenames: string[];
}> {
  const dryRun = options.dryRun !== false;
  const inspection = await inspectMongoOrphanGridFSFiles(store, {
    minAgeMs: options.minAgeMs,
    nowMs: options.nowMs,
  });

  const candidates = inspection.orphans.map(o => ({
    fileId: o.fileId,
    filename: o.filename,
    length: o.length,
    uploadDate: o.uploadDate,
  }));

  if (dryRun) {
    return {
      bucketName: PRISHA_GRIDFS_BUCKET_NAME,
      dryRun: true,
      candidateCount: candidates.length,
      protectedRecentCount: inspection.protectedRecent.length,
      deletedCount: 0,
      candidates,
      deletedFilenames: [],
    };
  }

  if (options.confirmation !== ORPHAN_CLEANUP_CONFIRMATION) {
    throw new MongoDomainError('Explicit orphan cleanup confirmation is required.', 403, 'validation');
  }

  const deletedFilenames: string[] = [];
  for (const orphan of inspection.orphans) {
    const removed = await deleteGridFSFile(store.database(), { fileId: orphan.fileId });
    if (removed) deletedFilenames.push(orphan.filename);
  }

  return {
    bucketName: PRISHA_GRIDFS_BUCKET_NAME,
    dryRun: false,
    candidateCount: candidates.length,
    protectedRecentCount: inspection.protectedRecent.length,
    deletedCount: deletedFilenames.length,
    candidates,
    deletedFilenames,
  };
}

export async function createMongoAttachmentMetadata(orderId: string, input: unknown, adminId: string, uploadsDir: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = mongoAttachmentMetadataSchema.parse(input);
  const inspected = await inspectMongoUpload(body.storagePath, body.mimeType, uploadsDir);
  if (inspected.sizeBytes !== body.sizeBytes) throw new MongoDomainError('Attachment size does not match stored metadata.', 409, 'conflict');
  const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: orderId, is_deleted: 0 });
  if (!order) throw new MongoDomainError('Order not found.', 404, 'not_found');
  const document: OrderAttachmentDocument = { _id: crypto.randomUUID(), order_id: orderId, file_name: body.fileName, mime_type: inspected.mimeType, size_bytes: inspected.sizeBytes, storage_path: body.storagePath, gridfs_file_id: body.gridfsFileId ?? null, sha256: inspected.sha256, note: body.note ?? null, uploaded_by_admin_id: adminId, created_at: new Date().toISOString() };
  await store.database().collection<OrderAttachmentDocument>('order_attachments').insertOne(document);
  return { attachment: { id: document._id, order_id: document.order_id, file_name: document.file_name, mime_type: document.mime_type, size_bytes: document.size_bytes, storage_path: document.storage_path, note: document.note, uploaded_by_admin_id: document.uploaded_by_admin_id, created_at: document.created_at }, sha256: inspected.sha256 };
}

export const mongoFilesDefaultStore = defaultMongoDomainStore;
