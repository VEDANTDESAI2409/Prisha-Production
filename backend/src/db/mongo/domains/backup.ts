import { createHash } from 'node:crypto';
import type { Document } from 'mongodb';
import { z } from 'zod';
import { defaultMongoDomainStore, MongoDomainError, runDomainTransaction, type MongoDomainStore } from './common';

export const MONGO_BACKUP_VERSION = 1;
export const MONGO_BACKUP_COLLECTIONS = [
  'code_counters', 'business_settings', 'customers', 'orders', 'order_items', 'order_status_history', 'order_attachments',
  'karigars', 'karigar_assignments', 'work_tasks', 'attendance', 'materials', 'material_movements', 'equipment_categories',
  'equipment', 'equipment_movements', 'expenses', 'expense_audit_logs', 'customer_payments', 'karigar_payments', 'calendar_events',
  'notifications', 'scheduled_reminders', 'activity_logs', 'schema_migrations',
] as const;
export const MONGO_BACKUP_EXCLUDED_SECURITY_COLLECTIONS = ['admins', 'admin_sessions', 'fcm_device_tokens', 'notification_outbox'] as const;
export type MongoBackupCollection = (typeof MONGO_BACKUP_COLLECTIONS)[number];
export interface MongoBackupPayload {
  backupVersion: number;
  createdAt: string;
  timezone: 'Asia/Kolkata';
  collections: readonly string[];
  excludedSecurityCollections: readonly string[];
  tables: Record<string, Document[]>;
  integritySha256: string;
}

function serializedCore(core: Omit<MongoBackupPayload, 'integritySha256'>): string { return JSON.stringify(core); }
function digest(core: Omit<MongoBackupPayload, 'integritySha256'>): string { return createHash('sha256').update(serializedCore(core)).digest('hex'); }

export async function exportMongoBackup(store: MongoDomainStore = defaultMongoDomainStore): Promise<MongoBackupPayload> {
  const tables: Record<string, Document[]> = {};
  for (const name of MONGO_BACKUP_COLLECTIONS) tables[name] = await store.database().collection<Document>(name).find({}).toArray();
  const core = { backupVersion: MONGO_BACKUP_VERSION, createdAt: new Date().toISOString(), timezone: 'Asia/Kolkata' as const, collections: MONGO_BACKUP_COLLECTIONS, excludedSecurityCollections: MONGO_BACKUP_EXCLUDED_SECURITY_COLLECTIONS, tables };
  return { ...core, integritySha256: digest(core) };
}

const backupSchema = z.object({ backupVersion: z.number().int(), createdAt: z.string().datetime(), timezone: z.literal('Asia/Kolkata'), collections: z.array(z.string()), excludedSecurityCollections: z.array(z.string()), tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))), integritySha256: z.string().regex(/^[a-f0-9]{64}$/) });

export function validateMongoBackup(input: unknown) {
  const parsed = backupSchema.safeParse(input);
  if (!parsed.success) return { valid: false, errors: ['Backup structure is invalid.'], tableCounts: Object.fromEntries(MONGO_BACKUP_COLLECTIONS.map(name => [name, 0])) };
  const backup = parsed.data;
  const errors: string[] = [];
  if (backup.backupVersion !== MONGO_BACKUP_VERSION) errors.push('Unsupported backup version.');
  if (JSON.stringify([...backup.collections].sort()) !== JSON.stringify([...MONGO_BACKUP_COLLECTIONS].sort())) errors.push('Backup collection manifest does not match this version.');
  for (const collection of MONGO_BACKUP_COLLECTIONS) {
    const documents = backup.tables[collection];
    if (!documents) { errors.push(`Missing collection data: ${collection}.`); continue; }
    const ids = new Set<string>();
    for (const [index, document] of documents.entries()) {
      if (typeof document._id !== 'string' || !document._id) errors.push(`${collection}[${index}] is missing a string _id.`);
      else if (ids.has(document._id)) errors.push(`${collection} contains a duplicate _id.`);
      else ids.add(document._id);
    }
  }
  if (!backup.tables.business_settings?.some(document => document._id === '1')) errors.push('Backup is missing the required business_settings singleton.');
  for (const collection of Object.keys(backup.tables)) if (!(MONGO_BACKUP_COLLECTIONS as readonly string[]).includes(collection)) errors.push(`Unexpected collection: ${collection}.`);
  const { integritySha256, ...core } = backup;
  if (digest(core) !== integritySha256) errors.push('Backup integrity checksum does not match.');
  const tableCounts = Object.fromEntries(MONGO_BACKUP_COLLECTIONS.map(name => [name, backup.tables[name]?.length ?? 0]));
  return { valid: errors.length === 0, errors, tableCounts };
}

export async function restoreMongoBackup(input: unknown, options: { dryRun?: boolean; confirmation?: string }, store: MongoDomainStore = defaultMongoDomainStore) {
  const validation = validateMongoBackup(input);
  if (!validation.valid) return { dryRun: options.dryRun ?? true, restoredCollections: 0, validation };
  const backup = backupSchema.parse(input);
  const validAdminIds = new Set((await store.database().collection<Document & { _id: string }>('admins').find({}, { projection: { _id: 1 } }).toArray()).map(admin => admin._id));
  for (const collection of MONGO_BACKUP_COLLECTIONS) {
    for (const document of backup.tables[collection] ?? []) {
      for (const key of ['admin_id', 'created_by_admin_id', 'changed_by_admin_id', 'marked_by_admin_id', 'uploaded_by_admin_id']) {
        const reference = document[key];
        if (typeof reference === 'string' && !validAdminIds.has(reference)) return { dryRun: true, restoredCollections: 0, validation: { valid: false, errors: [`${collection} references an admin that is not present in the target: ${key}.`], tableCounts: validation.tableCounts } };
      }
    }
  }
  if (options.dryRun !== false) return { dryRun: true, restoredCollections: 0, validation };
  if (options.confirmation !== 'RESTORE_MONGODB_BACKUP') throw new MongoDomainError('Explicit restore confirmation is required.', 403, 'validation');
  await runDomainTransaction(store, async session => {
    for (const collection of [...MONGO_BACKUP_COLLECTIONS].reverse()) await store.database().collection<Document>(collection).deleteMany({}, { session });
    for (const collection of MONGO_BACKUP_COLLECTIONS) {
      const documents = backup.tables[collection] ?? [];
      if (documents.length) await store.database().collection<Document>(collection).insertMany(documents, { session, ordered: true });
    }
    return true;
  });
  return { dryRun: false, restoredCollections: MONGO_BACKUP_COLLECTIONS.length, validation };
}
