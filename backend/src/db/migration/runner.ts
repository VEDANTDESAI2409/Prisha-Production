import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Collection, Db } from 'mongodb';
import { z } from 'zod';
import type { SnapshotSqliteClient } from './snapshot';
import { MIGRATION_BATCH_SIZE, SQLITE_TO_MONGO_MAP, toMongoMigrationDocument, type MigrationCollectionMap, type MongoMigrationDocument } from './mapping';

export const SQLITE_MONGO_MIGRATION_CONFIRMATION = 'APPLY_SQLITE_TO_MONGODB_MIGRATION';

export interface MigrationCollectionResult {
  sourceCount: number;
  importedCount: number;
  skippedCount: number;
  targetCountBefore: number;
}
export interface MigrationRunReport {
  formatVersion: 1;
  mode: 'DRY_RUN' | 'APPLIED';
  snapshotSha256: string;
  createdAt: string;
  sessionPolicy: 'INVALIDATED';
  unsupportedPendingNotificationCount: number;
  unsupportedPendingNotificationIds: string[];
  unsupportedLegacyRecords: Array<{ table: string; column: string; count: number; sampleIds: string[]; reason: string }>;
  collections: Record<string, MigrationCollectionResult>;
  errors: string[];
}

interface MigrationCheckpoint {
  formatVersion: 1;
  snapshotSha256: string;
  lastKeyByCollection: Record<string, string>;
  completedCollections: string[];
}
const migrationCheckpointSchema = z.object({ formatVersion: z.literal(1), snapshotSha256: z.string(), lastKeyByCollection: z.record(z.string(), z.string()), completedCollections: z.array(z.string()) }).strict();

export interface MigrationRunnerOptions {
  dryRun?: boolean;
  confirmation?: string;
  checkpointPath?: string;
  batchSize?: number;
  unsupportedPendingNotificationIds?: string[];
  unsupportedPendingNotificationCount?: number;
  unsupportedLegacyRecords?: MigrationRunReport['unsupportedLegacyRecords'];
}

function sourceRow(row: Record<string, unknown>): Record<string, unknown> { return Object.fromEntries(Object.entries(row)); }
function quoteIdentifier(value: string): string { return `"${value.replace(/"/g, '""')}"`; }
function emptyCheckpoint(snapshotSha256: string): MigrationCheckpoint { return { formatVersion: 1, snapshotSha256, lastKeyByCollection: {}, completedCollections: [] }; }

function readCheckpoint(filename: string, snapshotSha256: string): MigrationCheckpoint {
  try {
    const checkpoint = migrationCheckpointSchema.parse(JSON.parse(readFileSync(filename, 'utf8')));
    if (checkpoint.snapshotSha256 !== snapshotSha256) {
      throw new Error('Migration checkpoint does not match this snapshot.');
    }
    return checkpoint;
  } catch (error) {
    if (error instanceof Error && error.message === 'Migration checkpoint does not match this snapshot.') throw error;
    throw new Error('Migration checkpoint is unreadable; refusing to resume against an uncertain target state.');
  }
}

function saveCheckpoint(filename: string, checkpoint: MigrationCheckpoint): void {
  mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  const temp = `${filename}.tmp`;
  writeFileSync(temp, JSON.stringify(checkpoint, null, 2), { mode: 0o600 });
  renameSync(temp, filename);
}

async function sourceCount(source: SnapshotSqliteClient, mapping: MigrationCollectionMap): Promise<number> {
  if (!mapping.sourceTable) return 0;
  const result = await source.execute(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(mapping.sourceTable)}`);
  return Number(result.rows[0]?.count ?? 0);
}

async function sourcePage(source: SnapshotSqliteClient, mapping: MigrationCollectionMap, after: string | undefined, limit: number): Promise<Record<string, unknown>[]> {
  if (!mapping.sourceTable || !mapping.primaryKey) return [];
  const table = quoteIdentifier(mapping.sourceTable);
  const key = quoteIdentifier(mapping.primaryKey);
  const result = after === undefined
    ? await source.execute(`SELECT * FROM ${table} ORDER BY ${key} LIMIT ${Math.floor(limit)}`)
    : await source.execute(`SELECT * FROM ${table} WHERE ${key} > ? ORDER BY ${key} LIMIT ${Math.floor(limit)}`, [after]);
  return result.rows.map(sourceRow);
}

async function ensureEmptyTarget(db: Db): Promise<void> {
  for (const mapping of SQLITE_TO_MONGO_MAP) {
    if (await db.collection<MongoMigrationDocument>(mapping.targetCollection).estimatedDocumentCount() > 0) {
      throw new Error('Target MongoDB collections are not empty and no matching migration checkpoint exists. Use a fresh migration database.');
    }
  }
}

export async function runSqliteToMongoMigration(
  source: SnapshotSqliteClient,
  db: Db | null,
  snapshotSha256: string,
  options: MigrationRunnerOptions = {},
): Promise<MigrationRunReport> {
  const dryRun = options.dryRun !== false;
  if (!dryRun && options.confirmation !== SQLITE_MONGO_MIGRATION_CONFIRMATION) throw new Error('Explicit migration confirmation is required.');
  const pendingIds = options.unsupportedPendingNotificationIds ?? [];
  const pendingCount = options.unsupportedPendingNotificationCount ?? pendingIds.length;
  const unsupportedLegacyRecords = options.unsupportedLegacyRecords ?? [];
  const errors: string[] = [];
  if (!dryRun && pendingCount) throw new Error(`Migration cannot resume ${pendingCount} pending legacy notification deliveries; resolve them before cutover.`);
  if (!dryRun && unsupportedLegacyRecords.length) throw new Error(`Migration found ${unsupportedLegacyRecords.length} incompatible legacy field groups; resolve them before import.`);
  for (const issue of unsupportedLegacyRecords) errors.push(`${issue.table}.${issue.column}: ${issue.count} unsupported records; ${issue.reason}`);

  const collections: Record<string, MigrationCollectionResult> = {};
  const counts = new Map<string, number>();
  for (const mapping of SQLITE_TO_MONGO_MAP) {
    const count = await sourceCount(source, mapping);
    counts.set(mapping.targetCollection, count);
    const targetCountBefore = dryRun ? 0 : await requireDatabase(db).collection<MongoMigrationDocument>(mapping.targetCollection).countDocuments({});
    collections[mapping.targetCollection] = { sourceCount: count, importedCount: 0, skippedCount: mapping.policy === 'invalidate-sessions' ? count : 0, targetCountBefore };
  }
  if (dryRun) return { formatVersion: 1, mode: 'DRY_RUN', snapshotSha256, createdAt: new Date().toISOString(), sessionPolicy: 'INVALIDATED', unsupportedPendingNotificationCount: pendingCount, unsupportedPendingNotificationIds: [...pendingIds], unsupportedLegacyRecords: [...unsupportedLegacyRecords], collections, errors };

  const checkpointPath = options.checkpointPath;
  if (!checkpointPath) throw new Error('A persistent migration checkpoint path is required for resumable migration.');
  const checkpointExists = (() => { try { readFileSync(checkpointPath); return true; } catch { return false; } })();
  const checkpoint = checkpointExists ? readCheckpoint(checkpointPath, snapshotSha256) : emptyCheckpoint(snapshotSha256);
  const database = requireDatabase(db);
  if (!checkpointExists) await ensureEmptyTarget(database);

  for (const mapping of SQLITE_TO_MONGO_MAP) {
    const result = collections[mapping.targetCollection];
    const collection: Collection<MongoMigrationDocument> = database.collection<MongoMigrationDocument>(mapping.targetCollection);
    if (mapping.policy === 'invalidate-sessions') {
      await collection.deleteMany({});
      result.skippedCount = counts.get(mapping.targetCollection) ?? 0;
      checkpoint.completedCollections.push(mapping.targetCollection);
      saveCheckpoint(checkpointPath, checkpoint);
      continue;
    }
    if (mapping.policy === 'empty-new-collection') {
      checkpoint.completedCollections.push(mapping.targetCollection);
      saveCheckpoint(checkpointPath, checkpoint);
      continue;
    }
    if (checkpoint.completedCollections.includes(mapping.targetCollection)) {
      result.importedCount = result.sourceCount;
      continue;
    }

    let lastKey = checkpoint.lastKeyByCollection[mapping.targetCollection];
    while (true) {
      const rows = await sourcePage(source, mapping, lastKey, options.batchSize ?? MIGRATION_BATCH_SIZE);
      if (!rows.length) break;
      const operations = rows.map(row => {
        const document = toMongoMigrationDocument(row, mapping);
        return { replaceOne: { filter: { _id: document._id }, replacement: document, upsert: true } };
      });
      await collection.bulkWrite(operations, { ordered: true });
      result.importedCount += rows.length;
      const finalRow = rows[rows.length - 1];
      const finalKey = finalRow[mapping.primaryKey ?? ''];
      if (typeof finalKey !== 'string' && typeof finalKey !== 'number' && typeof finalKey !== 'bigint') throw new Error(`Migration cursor key is invalid for ${mapping.targetCollection}.`);
      lastKey = String(finalKey);
      checkpoint.lastKeyByCollection[mapping.targetCollection] = lastKey;
      saveCheckpoint(checkpointPath, checkpoint);
    }
    checkpoint.completedCollections.push(mapping.targetCollection);
    saveCheckpoint(checkpointPath, checkpoint);
  }

  for (const mapping of SQLITE_TO_MONGO_MAP) {
    const targetCount = await database.collection<MongoMigrationDocument>(mapping.targetCollection).countDocuments({});
    const expected = mapping.policy === 'copy' ? collections[mapping.targetCollection].sourceCount : 0;
    if (mapping.targetCollection === 'admin_sessions') continue;
    collections[mapping.targetCollection].importedCount = mapping.policy === 'copy' ? targetCount : 0;
    if (targetCount !== expected) errors.push(`${mapping.targetCollection}: expected ${expected} documents, found ${targetCount}.`);
  }
  return { formatVersion: 1, mode: 'APPLIED', snapshotSha256, createdAt: new Date().toISOString(), sessionPolicy: 'INVALIDATED', unsupportedPendingNotificationCount: pendingCount, unsupportedPendingNotificationIds: [...pendingIds], unsupportedLegacyRecords: [...unsupportedLegacyRecords], collections, errors };
}

function requireDatabase(db: Db | null): Db {
  if (!db) throw new Error('MongoDB connection is required for this operation.');
  return db;
}

export function migrationReportMarkdown(report: MigrationRunReport): string {
  const lines = ['# SQLite to MongoDB Migration Report', '', `- Mode: ${report.mode}`, `- Created: ${report.createdAt}`, `- Snapshot SHA-256: ${report.snapshotSha256}`, '- Admin sessions: invalidated; users must sign in again.', '', '| Collection | Source rows | Imported | Skipped | Target before |', '| --- | ---: | ---: | ---: | ---: |'];
  for (const [name, row] of Object.entries(report.collections)) lines.push(`| ${name} | ${row.sourceCount} | ${row.importedCount} | ${row.skippedCount} | ${row.targetCountBefore} |`);
  lines.push('', `- Pending legacy notification deliveries requiring review: ${report.unsupportedPendingNotificationCount}`, `- Unsupported legacy field groups: ${report.unsupportedLegacyRecords.length}`, `- Count/preflight errors: ${report.errors.length}`);
  for (const error of report.errors) lines.push(`- ${error}`);
  return `${lines.join('\n')}\n`;
}

export function normalizedDocumentDigest(document: Record<string, unknown>): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonical(item)]));
  };
  return createHash('sha256').update(JSON.stringify(canonical(document))).digest('hex');
}
