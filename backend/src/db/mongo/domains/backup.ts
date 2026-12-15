import { createHash } from 'node:crypto';
import type { Document } from 'mongodb';
import { z } from 'zod';
import { mongoConnection } from '../connection';
import { deleteGridFSFile, findGridFSFile, listGridFSFiles, PRISHA_GRIDFS_BUCKET_NAME, readGridFSBuffer, uploadBufferToGridFS } from '../gridfs';
import { defaultMongoDomainStore, MongoDomainError, runDomainTransaction, type MongoDomainStore } from './common';

export const MONGO_BACKUP_VERSION = 2;
export const SUPPORTED_BACKUP_VERSIONS = [1, 2] as const;
export const BACKUP_CHECKSUM_ALGORITHM = 'canonical-sha256-v1' as const;
export const MAX_BACKUP_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_BACKUP_RECOMMENDED_RAW_BYTES = 32 * 1024 * 1024;
export const MONGO_BACKUP_COLLECTIONS = [
  'code_counters', 'business_settings', 'customers', 'orders', 'order_items', 'order_status_history', 'order_attachments',
  'karigars', 'karigar_assignments', 'work_tasks', 'attendance', 'materials', 'material_movements', 'equipment_categories',
  'equipment', 'equipment_movements', 'expenses', 'expense_audit_logs', 'customer_payments', 'karigar_payments', 'calendar_events',
  'notifications', 'scheduled_reminders', 'activity_logs', 'schema_migrations',
] as const;
export const MONGO_BACKUP_EXCLUDED_SECURITY_COLLECTIONS = ['admins', 'admin_sessions', 'fcm_device_tokens', 'notification_outbox'] as const;
export type MongoBackupCollection = (typeof MONGO_BACKUP_COLLECTIONS)[number];

export interface MongoBackupFileManifestEntry {
  id: string;
  filename: string;
  contentType: string;
  length: number;
  sha256: string;
  uploadDate: string;
}

export interface MongoBackupFileEntry extends MongoBackupFileManifestEntry {
  metadata: Record<string, unknown>;
  contentBase64: string;
}

export interface MongoBackupPayload {
  backupVersion: number;
  checksumAlgorithm?: typeof BACKUP_CHECKSUM_ALGORITHM;
  appVersion: string;
  databaseName: string;
  createdAt: string;
  timezone: 'Asia/Kolkata';
  collections: readonly string[];
  excludedSecurityCollections: readonly string[];
  tables: Record<string, Document[]>;
  fileBucket: string;
  fileManifest: {
    totalFiles: number;
    totalBytes: number;
    missingReferences: string[];
    files: MongoBackupFileManifestEntry[];
  };
  files: MongoBackupFileEntry[];
  integritySha256: string;
}

export function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number') return Object.is(value, -0) ? 0 : value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map(item => canonicalizeJsonValue(item));
  }
  if (typeof (value as { toHexString?: () => string }).toHexString === 'function') {
    return (value as { toHexString: () => string }).toHexString();
  }
  const source = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort()) {
    const entry = source[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeJsonValue(entry);
    }
  }
  return sorted;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value));
}

function legacyDigest(core: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(core)).digest('hex');
}

function canonicalDigest(core: unknown): string {
  return createHash('sha256').update(canonicalJsonStringify(core)).digest('hex');
}

function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export async function exportMongoBackup(
  store: MongoDomainStore = defaultMongoDomainStore,
  options: { appVersion?: string; databaseName?: string } = {}
): Promise<MongoBackupPayload> {
  const db = store.database();
  const tables: Record<string, Document[]> = {};
  for (const name of MONGO_BACKUP_COLLECTIONS) {
    tables[name] = await db.collection<Document>(name).find({}).toArray();
  }

  const gridFiles = await listGridFSFiles(db);
  const files: MongoBackupFileEntry[] = [];
  const manifestFiles: MongoBackupFileManifestEntry[] = [];
  const missingReferences: string[] = [];
  const presentIds = new Set<string>();
  const presentFilenames = new Set<string>();
  let totalBytes = 0;

  for (const file of gridFiles) {
    const buffer = await readGridFSBuffer(db, file.fileId);
    if (!buffer) {
      missingReferences.push(file.filename);
      continue;
    }
    const sha256 = sha256Buffer(buffer);
    totalBytes += buffer.length;
    presentIds.add(file.fileId);
    presentFilenames.add(file.filename);

    const manifestEntry: MongoBackupFileManifestEntry = {
      id: file.fileId,
      filename: file.filename,
      contentType: file.contentType,
      length: buffer.length,
      sha256,
      uploadDate: file.uploadDate,
    };
    manifestFiles.push(manifestEntry);
    files.push({
      ...manifestEntry,
      metadata: file.metadata,
      contentBase64: buffer.toString('base64'),
    });
  }

  for (const att of tables.order_attachments ?? []) {
    const gid = typeof att.gridfs_file_id === 'string' ? att.gridfs_file_id : null;
    const sp = typeof att.storage_path === 'string' ? att.storage_path : null;
    if ((gid && !presentIds.has(gid)) || (sp && !presentFilenames.has(sp))) {
      if (sp) missingReferences.push(`order_attachments:${sp}`);
    }
  }
  for (const exp of tables.expenses ?? []) {
    const gid = typeof exp.receipt_gridfs_file_id === 'string' ? exp.receipt_gridfs_file_id : null;
    const rp = typeof exp.receipt_path === 'string' ? exp.receipt_path : null;
    if ((gid && !presentIds.has(gid)) || (rp && !presentFilenames.has(rp))) {
      if (rp) missingReferences.push(`expenses:${rp}`);
    }
  }

  const core: Omit<MongoBackupPayload, 'integritySha256'> = canonicalizeJsonValue({
    backupVersion: MONGO_BACKUP_VERSION,
    checksumAlgorithm: BACKUP_CHECKSUM_ALGORITHM,
    appVersion: options.appVersion || '1.0.0',
    databaseName: options.databaseName || mongoConnection.getDatabaseName(),
    createdAt: new Date().toISOString(),
    timezone: 'Asia/Kolkata',
    collections: MONGO_BACKUP_COLLECTIONS,
    excludedSecurityCollections: MONGO_BACKUP_EXCLUDED_SECURITY_COLLECTIONS,
    tables,
    fileBucket: PRISHA_GRIDFS_BUCKET_NAME,
    fileManifest: {
      totalFiles: manifestFiles.length,
      totalBytes,
      missingReferences,
      files: manifestFiles,
    },
    files,
  }) as Omit<MongoBackupPayload, 'integritySha256'>;

  return {
    ...core,
    integritySha256: canonicalDigest(core),
  };
}

const backupFileManifestSchema = z.object({
  id: z.string().min(1),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  length: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  uploadDate: z.string().min(1),
});

const backupFileSchema = backupFileManifestSchema.extend({
  metadata: z.record(z.string(), z.unknown()).default({}),
  contentBase64: z.string(),
});

const backupV1Schema = z.object({
  backupVersion: z.literal(1),
  createdAt: z.string().datetime(),
  timezone: z.literal('Asia/Kolkata'),
  collections: z.array(z.string()),
  excludedSecurityCollections: z.array(z.string()),
  tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
  integritySha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const backupV2Schema = z.object({
  backupVersion: z.literal(2),
  checksumAlgorithm: z.literal(BACKUP_CHECKSUM_ALGORITHM).optional(),
  appVersion: z.string().min(1),
  databaseName: z.string().min(1),
  createdAt: z.string().datetime(),
  timezone: z.literal('Asia/Kolkata'),
  collections: z.array(z.string()),
  excludedSecurityCollections: z.array(z.string()),
  tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
  fileBucket: z.string().min(1),
  fileManifest: z.object({
    totalFiles: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    missingReferences: z.array(z.string()).default([]),
    files: z.array(backupFileManifestSchema),
  }),
  files: z.array(backupFileSchema),
  integritySha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

const backupSchema = z.union([backupV2Schema, backupV1Schema]);

export function validateMongoBackup(input: unknown) {
  const parsed = backupSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      errors: ['Backup structure is invalid.'],
      warnings: [] as string[],
      missingFiles: [] as string[],
      corruptedFiles: [] as string[],
      tableCounts: Object.fromEntries(MONGO_BACKUP_COLLECTIONS.map(name => [name, 0])),
      fileCounts: { totalFiles: 0, totalBytes: 0 },
    };
  }

  const backup = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];
  const missingFiles: string[] = [];
  const corruptedFiles: string[] = [];

  if (JSON.stringify([...backup.collections].sort()) !== JSON.stringify([...MONGO_BACKUP_COLLECTIONS].sort())) {
    errors.push('Backup collection manifest does not match this version.');
  }

  for (const collection of MONGO_BACKUP_COLLECTIONS) {
    const documents = backup.tables[collection];
    if (!documents) {
      errors.push(`Missing collection data: ${collection}.`);
      continue;
    }
    const ids = new Set<string>();
    for (const [index, document] of documents.entries()) {
      if (typeof document._id !== 'string' || !document._id) {
        errors.push(`${collection}[${index}] is missing a string _id.`);
      } else if (ids.has(document._id)) {
        errors.push(`${collection} contains a duplicate _id.`);
      } else {
        ids.add(document._id);
      }
    }
  }

  if (!backup.tables.business_settings?.some(document => document._id === '1')) {
    errors.push('Backup is missing the required business_settings singleton.');
  }
  for (const collection of Object.keys(backup.tables)) {
    if (!(MONGO_BACKUP_COLLECTIONS as readonly string[]).includes(collection)) {
      errors.push(`Unexpected collection: ${collection}.`);
    }
  }

  const rawInput = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const { integritySha256: rawIntegritySha256, ...rawCore } = rawInput;
  const { integritySha256, ...parsedCore } = backup;
  const canonicalMatches = canonicalDigest(rawCore) === integritySha256 && rawIntegritySha256 === integritySha256;
  const legacyAllowed = !(backup.backupVersion === 2 && backup.checksumAlgorithm === BACKUP_CHECKSUM_ALGORITHM);
  const legacyMatches = legacyAllowed && (legacyDigest(rawCore) === integritySha256 || legacyDigest(parsedCore) === integritySha256);

  if (!canonicalMatches && !legacyMatches) {
    errors.push('Backup integrity checksum does not match.');
  }

  let totalFiles = 0;
  let totalBytes = 0;

  if (backup.backupVersion === 2) {
    if (backup.fileBucket !== PRISHA_GRIDFS_BUCKET_NAME) {
      errors.push(`Unexpected GridFS bucket: ${backup.fileBucket}.`);
    }
    if (backup.fileManifest.totalFiles !== backup.files.length) {
      errors.push('Backup file manifest count does not match files payload.');
    }
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();

    for (const file of backup.files) {
      if (seenIds.has(file.id)) {
        errors.push(`Backup contains duplicate file id: ${file.id}.`);
        continue;
      }
      if (seenNames.has(file.filename)) {
        errors.push(`Backup contains duplicate filename: ${file.filename}.`);
        continue;
      }
      seenIds.add(file.id);
      seenNames.add(file.filename);

      const buffer = Buffer.from(file.contentBase64, 'base64');
      const actualSha = sha256Buffer(buffer);
      if (buffer.length !== file.length || actualSha !== file.sha256) {
        corruptedFiles.push(file.filename);
        errors.push(`Backup file failed integrity check: ${file.filename}.`);
      } else {
        totalFiles += 1;
        totalBytes += buffer.length;
      }
    }

    if (totalBytes !== backup.fileManifest.totalBytes && corruptedFiles.length === 0) {
      errors.push('Backup file manifest totalBytes does not match decoded file payloads.');
    }

    for (const att of backup.tables.order_attachments ?? []) {
      const gid = typeof att.gridfs_file_id === 'string' ? att.gridfs_file_id : null;
      const sp = typeof att.storage_path === 'string' ? att.storage_path : null;
      if (gid && !seenIds.has(gid)) {
        missingFiles.push(sp || gid);
        errors.push(`Referenced GridFS attachment binary is missing from backup: ${sp || gid}.`);
      } else if (sp && !seenNames.has(sp)) {
        missingFiles.push(sp);
        warnings.push(`Legacy attachment reference has no binary payload in backup: ${sp}.`);
      }
    }

    for (const exp of backup.tables.expenses ?? []) {
      const gid = typeof exp.receipt_gridfs_file_id === 'string' ? exp.receipt_gridfs_file_id : null;
      const rp = typeof exp.receipt_path === 'string' ? exp.receipt_path : null;
      if (gid && !seenIds.has(gid)) {
        missingFiles.push(rp || gid);
        errors.push(`Referenced GridFS expense receipt binary is missing from backup: ${rp || gid}.`);
      } else if (rp && !seenNames.has(rp)) {
        missingFiles.push(rp);
        warnings.push(`Legacy expense receipt reference has no binary payload in backup: ${rp}.`);
      }
    }

    if (backup.fileManifest.missingReferences.length > 0) {
      warnings.push(`Backup recorded ${backup.fileManifest.missingReferences.length} missing file reference(s) at export time.`);
    }
  } else {
    const attCount = backup.tables.order_attachments?.length ?? 0;
    const receiptCount = (backup.tables.expenses ?? []).filter(e => typeof e.receipt_path === 'string' && e.receipt_path).length;
    if (attCount > 0 || receiptCount > 0) {
      warnings.push('Legacy v1 backup contains metadata only without GridFS file binary contents.');
    }
  }

  const tableCounts = Object.fromEntries(MONGO_BACKUP_COLLECTIONS.map(name => [name, backup.tables[name]?.length ?? 0]));
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    missingFiles,
    corruptedFiles,
    tableCounts,
    fileCounts: { totalFiles, totalBytes },
  };
}

export async function restoreMongoBackup(
  input: unknown,
  options: { dryRun?: boolean; confirmation?: string },
  store: MongoDomainStore = defaultMongoDomainStore
) {
  const validation = validateMongoBackup(input);
  if (!validation.valid) {
    return { dryRun: options.dryRun ?? true, restoredCollections: 0, restoredFiles: 0, skippedExistingFiles: 0, validation };
  }

  const backup = backupSchema.parse(input);
  const db = store.database();
  const validAdminIds = new Set(
    (await db.collection<Document & { _id: string }>('admins').find({}, { projection: { _id: 1 } }).toArray()).map(admin => admin._id)
  );

  for (const collection of MONGO_BACKUP_COLLECTIONS) {
    for (const document of backup.tables[collection] ?? []) {
      for (const key of ['admin_id', 'created_by_admin_id', 'changed_by_admin_id', 'marked_by_admin_id', 'uploaded_by_admin_id']) {
        const reference = document[key];
        if (typeof reference === 'string' && !validAdminIds.has(reference)) {
          return {
            dryRun: true,
            restoredCollections: 0,
            restoredFiles: 0,
            skippedExistingFiles: 0,
            validation: {
              ...validation,
              valid: false,
              errors: [`${collection} references an admin that is not present in the target: ${key}.`],
            },
          };
        }
      }
    }
  }

  let wouldRestoreFiles = 0;
  let wouldSkipFiles = 0;
  if (backup.backupVersion === 2) {
    for (const file of backup.files) {
      const existingById = await findGridFSFile(db, { fileId: file.id });
      if (existingById) {
        const existingSha = typeof existingById.metadata.sha256 === 'string' ? existingById.metadata.sha256 : null;
        if (existingSha === file.sha256 && existingById.length === file.length && existingById.filename === file.filename) {
          wouldSkipFiles += 1;
        } else {
          return {
            dryRun: true,
            restoredCollections: 0,
            restoredFiles: 0,
            skippedExistingFiles: 0,
            validation: {
              ...validation,
              valid: false,
              errors: [`Target GridFS already contains a conflicting file for id ${file.id} (${file.filename}).`],
            },
          };
        }
      } else {
        const existingByName = await findGridFSFile(db, { filename: file.filename });
        if (existingByName) {
          return {
            dryRun: true,
            restoredCollections: 0,
            restoredFiles: 0,
            skippedExistingFiles: 0,
            validation: {
              ...validation,
              valid: false,
              errors: [
                `Target GridFS already contains filename ${file.filename} under a different id (${existingByName.fileId} vs ${file.id}); aborting to avoid broken references.`,
              ],
            },
          };
        }
        wouldRestoreFiles += 1;
      }
    }
  }

  if (options.dryRun !== false) {
    return {
      dryRun: true,
      restoredCollections: 0,
      restoredFiles: wouldRestoreFiles,
      skippedExistingFiles: wouldSkipFiles,
      validation,
    };
  }

  if (options.confirmation !== 'RESTORE_MONGODB_BACKUP') {
    throw new MongoDomainError('Explicit restore confirmation is required.', 403, 'validation');
  }

  const uploadedDuringRestore: string[] = [];
  let restoredFiles = 0;
  let skippedExistingFiles = 0;

  try {
    if (backup.backupVersion === 2) {
      for (const file of backup.files) {
        const existingById = await findGridFSFile(db, { fileId: file.id });
        if (existingById) {
          skippedExistingFiles += 1;
          continue;
        }
        const buffer = Buffer.from(file.contentBase64, 'base64');
        const stored = await uploadBufferToGridFS(db, {
          fileId: file.id,
          filename: file.filename,
          contentType: file.contentType,
          buffer,
          metadata: file.metadata,
        });
        uploadedDuringRestore.push(stored.fileId);
        restoredFiles += 1;
      }
    }

    await runDomainTransaction(store, async session => {
      for (const collection of [...MONGO_BACKUP_COLLECTIONS].reverse()) {
        await db.collection<Document>(collection).deleteMany({}, { session });
      }
      for (const collection of MONGO_BACKUP_COLLECTIONS) {
        const documents = backup.tables[collection] ?? [];
        if (documents.length) {
          await db.collection<Document>(collection).insertMany(documents, { session, ordered: true });
        }
      }
      return true;
    });
  } catch (error) {
    // Roll back any newly uploaded GridFS files if the DB transaction failed
    for (const fileId of uploadedDuringRestore) {
      await deleteGridFSFile(db, { fileId }).catch(() => {});
    }
    throw error;
  }

  return {
    dryRun: false,
    restoredCollections: MONGO_BACKUP_COLLECTIONS.length,
    restoredFiles,
    skippedExistingFiles,
    validation,
  };
}
