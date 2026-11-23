import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { OrderAttachmentDocument, ExpenseDocument, OrderDocument } from './models';
import { defaultMongoDomainStore, MongoDomainError, type MongoDomainStore } from './common';

const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/csv', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);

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

function detectMime(buffer: Buffer, fileName: string): string | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && /\.(xlsx)$/i.test(fileName)) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (buffer.length >= 8 && buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])) && /\.(xls)$/i.test(fileName)) return 'application/vnd.ms-excel';
  if (/\.csv$/i.test(fileName) && buffer.length > 0 && !buffer.includes(0)) {
    const text = buffer.toString('utf8');
    if (!text.includes('\ufffd')) return 'text/csv';
  }
  return null;
}

export async function inspectMongoUpload(storageName: string, declaredMime: string, uploadsDir: string, maxBytes = 10 * 1024 * 1024) {
  if (!ALLOWED_MIME.has(declaredMime)) throw new MongoDomainError('Unsupported attachment type.', 400, 'validation');
  const target = resolveMongoUploadPath(storageName, uploadsDir);
  if (!target) throw new MongoDomainError('Unsafe attachment path.', 400, 'validation');
  let stat: fs.Stats;
  try { stat = fs.statSync(target); } catch { throw new MongoDomainError('Attachment file does not exist.', 404, 'not_found'); }
  if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) throw new MongoDomainError('Attachment is empty or exceeds the allowed size.', 400, 'validation');
  const file = fs.readFileSync(target);
  const actualMime = detectMime(file.subarray(0, 4096), storageName);
  if (!actualMime || actualMime !== declaredMime && !(declaredMime === 'image/jpg' && actualMime === 'image/jpeg')) throw new MongoDomainError('Attachment content does not match its declared type.', 400, 'validation');
  return { storagePath: storageName, sizeBytes: stat.size, mimeType: actualMime, sha256: crypto.createHash('sha256').update(file).digest('hex') };
}

export const mongoAttachmentMetadataSchema = z.object({ fileName: z.string().trim().min(1).max(255), mimeType: z.string().min(1).max(120), sizeBytes: z.number().int().positive().max(10 * 1024 * 1024), storagePath: z.string().min(1).max(255), note: z.string().max(500).nullable().optional() });

export async function findMongoOrphanUploadNames(uploadsDir: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<string[]> {
  const referenced = new Set<string>();
  const [attachments, expenses] = await Promise.all([
    store.database().collection<OrderAttachmentDocument>('order_attachments').find({}, { projection: { storage_path: 1 } }).toArray(),
    store.database().collection<ExpenseDocument>('expenses').find({ receipt_path: { $type: 'string' } }, { projection: { receipt_path: 1 } }).toArray(),
  ]);
  for (const record of attachments) if (record.storage_path) referenced.add(record.storage_path);
  for (const record of expenses) if (record.receipt_path) referenced.add(record.receipt_path);
  return fs.readdirSync(uploadsDir, { withFileTypes: true }).filter(entry => entry.isFile() && !referenced.has(entry.name)).map(entry => entry.name).filter(name => resolveMongoUploadPath(name, uploadsDir) !== null);
}

export async function createMongoAttachmentMetadata(orderId: string, input: unknown, adminId: string, uploadsDir: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = mongoAttachmentMetadataSchema.parse(input);
  const inspected = await inspectMongoUpload(body.storagePath, body.mimeType, uploadsDir);
  if (inspected.sizeBytes !== body.sizeBytes) throw new MongoDomainError('Attachment size does not match stored metadata.', 409, 'conflict');
  const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: orderId, is_deleted: 0 });
  if (!order) throw new MongoDomainError('Order not found.', 404, 'not_found');
  const document: OrderAttachmentDocument = { _id: crypto.randomUUID(), order_id: orderId, file_name: body.fileName, mime_type: inspected.mimeType, size_bytes: inspected.sizeBytes, storage_path: body.storagePath, note: body.note ?? null, uploaded_by_admin_id: adminId, created_at: new Date().toISOString() };
  await store.database().collection<OrderAttachmentDocument>('order_attachments').insertOne(document);
  return { attachment: { id: document._id, order_id: document.order_id, file_name: document.file_name, mime_type: document.mime_type, size_bytes: document.size_bytes, storage_path: document.storage_path, note: document.note, uploaded_by_admin_id: document.uploaded_by_admin_id, created_at: document.created_at }, sha256: inspected.sha256 };
}

export const mongoFilesDefaultStore = defaultMongoDomainStore;
