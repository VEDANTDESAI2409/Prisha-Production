import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Db } from 'mongodb';
import type { SnapshotSqliteClient, SnapshotClientFactory } from '../src/db/migration/snapshot';
import { createSqliteMigrationSnapshot } from '../src/db/migration/snapshot';
import { SQLITE_TO_MONGO_MAP, toMongoMigrationDocument } from '../src/db/migration/mapping';
import { runSqliteToMongoMigration, SQLITE_MONGO_MIGRATION_CONFIRMATION } from '../src/db/migration/runner';
import { FilesystemMigrationStorage, migratePhysicalUploads } from '../src/db/migration/files';
import { compareMigrationDocuments, compareNumericTotals } from '../src/db/migration/reconcile';

function fakeSource(rows: Record<string, Record<string, unknown>[]>): SnapshotSqliteClient {
  return {
    async execute(sql, args) {
      if (sql.includes('PRAGMA integrity_check')) return { rows: [{ integrity_check: 'ok' }] };
      if (sql.includes('PRAGMA foreign_key_check')) return { rows: [] };
      if (sql.includes('SELECT id FROM notifications')) return { rows: (rows.notifications ?? []).filter(row => ['PENDING', 'PROCESSING'].includes(String(row.delivery_status))).map(row => ({ id: row.id })) };
      const table = sql.match(/FROM "([a-z_]+)"/i)?.[1] ?? sql.match(/FROM ([a-z_]+)/i)?.[1];
      if (!table) return { rows: [] };
      const sourceRows = rows[table] ?? [];
      if (sql.includes('COUNT(*)')) return { rows: [{ count: sourceRows.length }] };
      if (!sql.includes('SELECT *')) return { rows: [] };
      const mapping = SQLITE_TO_MONGO_MAP.find(item => item.sourceTable === table);
      const keyName = mapping?.primaryKey ?? 'id';
      const after = args?.[0];
      const limit = Number(sql.match(/LIMIT (\d+)/i)?.[1] ?? 250);
      return { rows: sourceRows.filter(row => after === undefined || String(row[keyName]).localeCompare(String(after), undefined, { numeric: true }) > 0).sort((left, right) => String(left[keyName]).localeCompare(String(right[keyName]), undefined, { numeric: true })).slice(0, limit).map(row => structuredClone(row)) };
    },
    async close() {},
  };
}

class FakeTarget {
  private readonly collections = new Map<string, Map<string, Record<string, unknown>>>();
  collection(name: string) {
    let docs = this.collections.get(name);
    if (!docs) { docs = new Map(); this.collections.set(name, docs); }
    const records = docs;
    return {
      estimatedDocumentCount: async () => records.size,
      countDocuments: async (filter: Record<string, unknown> = {}) => typeof filter._id === 'string' ? Number(records.has(filter._id)) : records.size,
      deleteMany: async () => { const deletedCount = records.size; records.clear(); return { deletedCount }; },
      bulkWrite: async (operations: ReadonlyArray<{ replaceOne: { replacement: { _id: string }; filter: { _id: string } } }>) => {
        for (const operation of operations) records.set(operation.replaceOne.filter._id, structuredClone(operation.replaceOne.replacement));
        return { ok: 1 };
      },
      findOne: async (filter: Record<string, unknown>) => typeof filter._id === 'string' ? records.get(filter._id) ?? null : null,
      rows: () => [...records.values()],
    };
  }
  database(): Db { return this as unknown as Db; }
  get(name: string, id: string) { return this.collections.get(name)?.get(id); }
}

test('migration mapping preserves string IDs, nullable values, references, and legacy primary-key conversions', () => {
  const counter = toMongoMigrationDocument({ key: 'ORD-2026', next_seq: 17 }, SQLITE_TO_MONGO_MAP.find(row => row.sourceTable === 'code_counters')!);
  assert.deepEqual(counter, { _id: 'ORD-2026', next_seq: 17 });
  const settings = toMongoMigrationDocument({ id: 1, tagline: '', logo_data_url: null }, SQLITE_TO_MONGO_MAP.find(row => row.sourceTable === 'business_settings')!);
  assert.deepEqual(settings, { _id: '1', tagline: '', logo_data_url: null });
  const migration = toMongoMigrationDocument({ version: 2, name: 'indexes', checksum: 'abc', applied_at: '2026-11-22T00:00:00.000Z' }, SQLITE_TO_MONGO_MAP.find(row => row.sourceTable === 'schema_migrations')!);
  assert.equal(migration._id, '2');
  assert.equal(migration.version, 2);
  const order = toMongoMigrationDocument({ id: 'order-a', customer_id: 'customer-a', agreed_total_paise: 19501 }, SQLITE_TO_MONGO_MAP.find(row => row.sourceTable === 'orders')!);
  assert.equal(order._id, 'order-a');
  assert.equal(order.customer_id, 'customer-a');
  assert.equal(order.agreed_total_paise, 19501);
});

test('reconciliation detects missing or altered references and paise/inventory total mismatches', () => {
  const expected = [
    { _id: 'order-1', customer_id: 'customer-1', agreed_total_paise: 12501 },
    { _id: 'order-2', customer_id: 'customer-2', agreed_total_paise: 9800 },
  ];
  const comparison = compareMigrationDocuments(expected, [expected[0], { ...expected[1], customer_id: 'wrong-customer' }]);
  assert.equal(comparison.matchingDocuments, 1);
  assert.deepEqual(comparison.mismatchedIds, ['order-2']);
  assert.deepEqual(comparison.missingIds, []);
  assert.deepEqual(compareMigrationDocuments([expected[0]], []).missingIds, ['order-1']);
  assert.deepEqual(compareNumericTotals({ revenuePaise: 22301, payoutsPaise: 7000 }, { revenuePaise: 22301, payoutsPaise: 7000 }), { status: 'PASS', mismatches: [] });
  assert.deepEqual(compareNumericTotals({ revenuePaise: 22301, stockQty: 12 }, { revenuePaise: 22300, stockQty: 12 }), { status: 'FAIL', mismatches: ['revenuePaise'] });
});

test('snapshot uses WAL-aware VACUUM INTO, verifies integrity, records counts, and leaves source intact', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prisha-snapshot-test-'));
  try {
    const sourceFile = path.join(root, 'source.db'); const snapshotFile = path.join(root, 'snapshot.db');
    fs.writeFileSync(sourceFile, 'source-placeholder');
    const before = crypto.createHash('sha256').update(fs.readFileSync(sourceFile)).digest('hex');
    const factory: SnapshotClientFactory = url => ({
      async execute(sql) {
        if (sql.startsWith('VACUUM INTO ')) { fs.writeFileSync(snapshotFile, 'consistent-mock-snapshot'); return { rows: [] }; }
        if (sql.includes('PRAGMA integrity_check')) return { rows: [{ integrity_check: 'ok' }] };
        if (sql.includes('COUNT(*)') && sql.includes('delivery_status')) return { rows: [{ count: 0 }] };
        if (sql.includes('SELECT id FROM notifications')) return { rows: [] };
        if (sql.includes('COUNT(*)')) return { rows: [{ count: url.includes('snapshot.db') ? 3 : 0 }] };
        return { rows: [] };
      },
      async close() {},
    });
    const manifest = await createSqliteMigrationSnapshot(`file:${sourceFile}`, snapshotFile, factory);
    assert.equal(manifest.sqliteIntegrity, 'ok');
    assert.equal(manifest.sourceCounts.customers, 3);
    assert.equal(manifest.invalidatedSessionCount, 3);
    assert.equal(manifest.unsupportedPendingNotificationIds.length, 0);
    assert.equal(manifest.snapshotSha256, crypto.createHash('sha256').update(fs.readFileSync(snapshotFile)).digest('hex'));
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(sourceFile)).digest('hex'), before);
    assert.ok(SQLITE_TO_MONGO_MAP.some(mapping => mapping.targetCollection === 'notification_outbox' && mapping.policy === 'empty-new-collection'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('migration dry-run is read-only and apply resumes idempotently with explicit confirmation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prisha-migration-test-'));
  try {
    const data = {
      admins: [{ id: 'admin-1', name: 'Owner', username: 'owner', email: 'owner@example.test', password_hash: 'hash', recovery_key_hash: 'hash2' }],
      admin_sessions: [{ id: 'session-1', admin_id: 'admin-1', token_hash: 'session-hash' }],
      business_settings: [{ id: 1, business_name: 'Prisha', tagline: '', logo_data_url: null }],
      customers: [{ id: 'customer-1', customer_code: 'CUS-0001', full_name: 'Customer', primary_mobile: '1' }],
      orders: [{ id: 'order-1', customer_id: 'customer-1', order_code: 'ORD-1', agreed_total_paise: 9000 }],
      notifications: [{ id: 'notification-1', type: 'ORDER', title: 'Ready', message: 'Ready', delivery_status: 'DELIVERED' }],
      code_counters: [{ key: 'ORD-2026', next_seq: 1 }],
      schema_migrations: [{ version: 1, name: 'initial', checksum: 'abc', applied_at: '2026-11-22T00:00:00.000Z' }],
    };
    const source = fakeSource(data);
    const target = new FakeTarget();
    const digest = 'a'.repeat(64);
    const plan = await runSqliteToMongoMigration(source, null, digest, { dryRun: true });
    assert.equal(plan.mode, 'DRY_RUN');
    assert.equal(target.collection('admins').rows().length, 0);
    await assert.rejects(runSqliteToMongoMigration(source, target.database(), digest, { dryRun: false, checkpointPath: path.join(root, 'checkpoint.json') }));
    const blocked = await runSqliteToMongoMigration(source, null, digest, { dryRun: true, unsupportedLegacyRecords: [{ table: 'orders', column: 'status', count: 1, sampleIds: ['order-1'], reason: 'unsupported type' }] });
    assert.equal(blocked.errors.length, 1);
    await assert.rejects(runSqliteToMongoMigration(source, target.database(), digest, { dryRun: false, confirmation: SQLITE_MONGO_MIGRATION_CONFIRMATION, checkpointPath: path.join(root, 'checkpoint.json'), unsupportedPendingNotificationIds: ['notification-1'] }));
    assert.equal(target.collection('admins').rows().length, 0);
    const options = { dryRun: false, confirmation: SQLITE_MONGO_MIGRATION_CONFIRMATION, checkpointPath: path.join(root, 'checkpoint.json'), batchSize: 1 };
    const first = await runSqliteToMongoMigration(source, target.database(), digest, options);
    assert.equal(first.errors.length, 0);
    assert.equal(target.get('admins', 'admin-1')?.password_hash, 'hash');
    assert.equal(target.get('business_settings', '1')?._id, '1');
    assert.equal(target.get('orders', 'order-1')?.customer_id, 'customer-1');
    assert.equal(target.get('code_counters', 'ORD-2026')?.next_seq, 1);
    assert.equal(target.get('schema_migrations', '1')?.version, 1);
    assert.equal(target.collection('admin_sessions').rows().length, 0);
    const second = await runSqliteToMongoMigration(source, target.database(), digest, options);
    assert.equal(second.errors.length, 0);
    assert.equal(second.collections.admins.importedCount, 1);
    assert.equal(target.collection('admins').rows().length, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('physical upload migration hashes referenced and orphaned files, blocks traversal, and never deletes sources', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prisha-files-migration-'));
  try {
    const sourceRoot = path.join(root, 'source'); const destinationRoot = path.join(root, 'destination');
    fs.mkdirSync(path.join(sourceRoot, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(sourceRoot, 'nested', 'receipt.pdf'), '%PDF-source');
    fs.writeFileSync(path.join(sourceRoot, 'orphan.txt'), 'orphan stays preserved');
    const source: SnapshotSqliteClient = {
      async execute(sql) {
        if (sql.includes('order_attachments')) return { rows: [{ id: 'attachment-1', storage_path: 'nested/receipt.pdf' }, { id: 'attachment-2', storage_path: '../escape.pdf' }, { id: 'attachment-3', storage_path: 'missing.pdf' }] };
        if (sql.includes('FROM expenses')) return { rows: [] };
        return { rows: [] };
      },
      async close() {},
    };
    const storage = new FilesystemMigrationStorage(destinationRoot);
    await assert.rejects(storage.has('../escape'));
    const report = await migratePhysicalUploads(sourceRoot, storage, source);
    assert.equal(report.status, 'FAILED');
    assert.equal(report.missingMetadataFiles.length, 2);
    assert.deepEqual(report.orphanFiles, ['orphan.txt']);
    assert.equal(await storage.sha256('nested/receipt.pdf'), crypto.createHash('sha256').update('%PDF-source').digest('hex'));
    assert.equal(await storage.sha256('orphan.txt'), crypto.createHash('sha256').update('orphan stays preserved').digest('hex'));
    assert.equal(fs.existsSync(path.join(sourceRoot, 'nested', 'receipt.pdf')), true);
    assert.equal(fs.existsSync(path.join(sourceRoot, 'orphan.txt')), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
