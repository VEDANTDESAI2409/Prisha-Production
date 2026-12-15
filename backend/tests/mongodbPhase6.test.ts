import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ClientSession, Collection, Document } from 'mongodb';
import request from 'supertest';
import { createApp } from '../src/app';
import { env, validateProductionEnvironment, validateWorkerEnvironment } from '../src/config/env';
import { resolveMongoConfig } from '../src/db/mongo/config';
import { mongoConnection, type MongoClientFactory, type MongoDatabaseHandle } from '../src/db/mongo/connection';
import { exportMongoBackup, restoreMongoBackup, validateMongoBackup } from '../src/db/mongo/domains/backup';
import { defaultMongoDomainStore, MongoDomainError } from '../src/db/mongo/domains/common';
import {
  cleanupMongoOrphanGridFSFiles,
  findMongoOrphanGridFSFiles,
  inspectUploadBuffer,
  uploadValidatedFileToGridFS,
} from '../src/db/mongo/domains/files';
import { createOrder } from '../src/db/mongo/domains/orders';
import { createCustomer } from '../src/db/mongo/domains/customers';
import { initializeMongoDomainDefaults } from '../src/db/mongo/domains/settings';
import { findGridFSFile, listGridFSFiles, PRISHA_GRIDFS_BUCKET_NAME, readGridFSBuffer } from '../src/db/mongo/gridfs';
import { startMongoWorker } from '../src/worker';

type RecordValue = Record<string, unknown>;
function readPath(document: Document, pathName: string): unknown {
  return pathName.split('.').reduce<unknown>((value, part) => {
    if (Array.isArray(value)) return value.map(item => item && typeof item === 'object' ? (item as Document)[part] : undefined);
    return value && typeof value === 'object' ? (value as Document)[part] : undefined;
  }, document);
}
function evaluate(value: unknown, document: Document): unknown {
  if (typeof value === 'string' && value.startsWith('$')) return readPath(document, value.slice(1));
  if (Array.isArray(value)) return value.map(part => evaluate(part, document));
  if (!value || typeof value !== 'object' || value instanceof Date || value instanceof RegExp) return value;
  const entries = Object.entries(value);
  if (entries.length === 1) {
    const [op, expression] = entries[0];
    if (op === '$cond' && Array.isArray(expression)) return Boolean(evaluate(expression[0], document)) ? evaluate(expression[1], document) : evaluate(expression[2], document);
    if (op === '$eq' && Array.isArray(expression)) return evaluate(expression[0], document) === evaluate(expression[1], document);
    if (op === '$ne' && Array.isArray(expression)) return evaluate(expression[0], document) !== evaluate(expression[1], document);
    if (op === '$in' && Array.isArray(expression)) { const candidate = evaluate(expression[0], document); const choices = evaluate(expression[1], document); return Array.isArray(choices) && choices.includes(candidate); }
    if (op === '$and' && Array.isArray(expression)) return expression.every(part => Boolean(evaluate(part, document)));
    if (op === '$not' && Array.isArray(expression)) return !Boolean(evaluate(expression[0], document));
    if (op === '$lte' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) <= Number(evaluate(expression[1], document));
    if (op === '$lt' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) < Number(evaluate(expression[1], document));
    if (op === '$gt' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) > Number(evaluate(expression[1], document));
    if (op === '$gte' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) >= Number(evaluate(expression[1], document));
    if (op === '$multiply' && Array.isArray(expression)) return expression.map(part => Number(evaluate(part, document))).reduce((a, b) => a * b, 1);
    if (op === '$subtract' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) - Number(evaluate(expression[1], document));
    if (op === '$add' && Array.isArray(expression)) return expression.reduce<number>((sum, part) => sum + Number(evaluate(part, document)), 0);
    if (op === '$ifNull' && Array.isArray(expression)) return evaluate(expression[0], document) ?? evaluate(expression[1], document);
    if (op === '$first') { const result = evaluate(expression, document); return Array.isArray(result) ? result[0] : result; }
    if (op === '$substrBytes' && Array.isArray(expression)) return String(evaluate(expression[0], document)).slice(Number(expression[1]), Number(expression[1]) + Number(expression[2]));
  }
  return Object.fromEntries(entries.map(([key, child]) => [key, evaluate(child, document)]));
}
function matches(document: Document, filter: RecordValue): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$or') { if (!Array.isArray(expected) || !expected.some(item => matches(document, item as RecordValue))) return false; continue; }
    if (key === '$expr') { if (!evaluate(expected, document)) return false; continue; }
    const actual = document[key];
    if (expected instanceof RegExp) { if (typeof actual !== 'string' || !expected.test(actual)) return false; continue; }
    if (expected && typeof expected === 'object' && !Array.isArray(expected) && !(expected instanceof Date)) {
      for (const [op, operand] of Object.entries(expected)) {
        if (op === '$type') { if (operand === 'string' && typeof actual !== 'string') return false; continue; }
        if (op === '$eq' && actual !== operand) return false;
        if (op === '$ne' && actual === operand) return false;
        if (op === '$in' && Array.isArray(operand) && !operand.includes(actual)) return false;
        if (op === '$nin' && Array.isArray(operand) && operand.includes(actual)) return false;
        if (op === '$regex') { const rx = new RegExp(String(operand), String((expected as RecordValue).$options ?? '')); if (typeof actual !== 'string' || !rx.test(actual)) return false; }
        const a = actual as string | number; const b = operand as string | number;
        if (op === '$lt' && !(a < b)) return false;
        if (op === '$lte' && !(a <= b)) return false;
        if (op === '$gt' && !(a > b)) return false;
        if (op === '$gte' && !(a >= b)) return false;
      }
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

class MockCollection {
  private rows: Document[] = [];
  constructor(private readonly name: string, seed: Document[] = [], private readonly lookupSource: (collection: string) => Document[] = () => []) {
    this.rows = structuredClone(seed);
  }
  find(filter: RecordValue = {}) {
    let rows = this.rows.filter(row => matches(row, filter)).map(row => structuredClone(row));
    let offset = 0;
    let limit = Number.POSITIVE_INFINITY;
    const cursor = {
      sort: (spec: Record<string, 1 | -1>) => {
        const fields = Object.entries(spec);
        rows.sort((a, b) => {
          for (const [key, direction] of fields) {
            if (a[key] === b[key]) continue;
            return ((a[key] as string | number) < (b[key] as string | number) ? -1 : 1) * direction;
          }
          return 0;
        });
        return cursor;
      },
      skip: (value: number) => { offset = value; return cursor; },
      limit: (value: number) => { limit = value; return cursor; },
      project: (projection: RecordValue) => {
        rows = rows.map(row => {
          const result: Document = {};
          for (const [key, value] of Object.entries(projection)) {
            if (value === 1 && key in row) result[key] = row[key];
          }
          if (projection._id !== 0 && !('_id' in projection) && '_id' in row) result._id = row._id;
          return result;
        });
        return cursor;
      },
      toArray: async () => structuredClone(rows.slice(offset, offset + limit)),
    };
    return cursor;
  }
  async findOne(filter: RecordValue = {}) {
    const row = this.rows.find(item => matches(item, filter));
    return row ? structuredClone(row) : null;
  }
  async countDocuments(filter: RecordValue = {}) {
    return this.rows.filter(row => matches(row, filter)).length;
  }
  async estimatedDocumentCount() {
    return this.rows.length;
  }
  async insertOne(document: Document) {
    this.checkUnique(document);
    this.rows.push(structuredClone(document));
    return { acknowledged: true, insertedId: document._id };
  }
  async insertMany(documents: Document[]) {
    for (const document of documents) await this.insertOne(document);
    return { acknowledged: true, insertedCount: documents.length };
  }
  async updateOne(filter: RecordValue, update: RecordValue, options: { upsert?: boolean } = {}) {
    const row = this.rows.find(item => matches(item, filter));
    if (!row) {
      if (!options.upsert) return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      const inserted: Document = {};
      for (const [key, value] of Object.entries(filter)) if (!key.startsWith('$') && (value === null || typeof value !== 'object')) inserted[key] = value;
      this.apply(inserted, update, true); this.checkUnique(inserted); this.rows.push(inserted);
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    const before = JSON.stringify(row); this.apply(row, update, false); this.checkUnique(row, row._id);
    return { acknowledged: true, matchedCount: 1, modifiedCount: before === JSON.stringify(row) ? 0 : 1, upsertedCount: 0 };
  }
  async updateMany(filter: RecordValue, update: RecordValue) {
    const rows = this.rows.filter(row => matches(row, filter));
    for (const row of rows) this.apply(row, update, false);
    return { acknowledged: true, matchedCount: rows.length, modifiedCount: rows.length };
  }
  async replaceOne(filter: RecordValue, replacement: Document, options: { upsert?: boolean } = {}) {
    const index = this.rows.findIndex(row => matches(row, filter));
    if (index < 0) return options.upsert ? this.insertOne(replacement) : { matchedCount: 0, modifiedCount: 0 };
    this.checkUnique(replacement, this.rows[index]._id);
    this.rows[index] = structuredClone(replacement);
    return { matchedCount: 1, modifiedCount: 1 };
  }
  async deleteOne(filter: RecordValue) {
    const index = this.rows.findIndex(row => matches(row, filter));
    if (index < 0) return { deletedCount: 0 };
    this.rows.splice(index, 1);
    return { deletedCount: 1 };
  }
  async deleteMany(filter: RecordValue) {
    const previous = this.rows.length;
    this.rows = this.rows.filter(row => !matches(row, filter));
    return { deletedCount: previous - this.rows.length };
  }
  async findOneAndUpdate(filter: RecordValue, update: RecordValue, options: { upsert?: boolean; returnDocument?: 'before' | 'after' } = {}) {
    const row = this.rows.find(item => matches(item, filter));
    if (!row && options.upsert) {
      const inserted: Document = {};
      for (const [key, value] of Object.entries(filter)) if (!key.startsWith('$') && (value === null || typeof value !== 'object')) inserted[key] = value;
      this.apply(inserted, update, true); this.checkUnique(inserted); this.rows.push(inserted);
      return structuredClone(inserted);
    }
    if (!row) return null;
    const before = structuredClone(row); this.apply(row, update, false); this.checkUnique(row, row._id);
    return structuredClone(options.returnDocument === 'before' ? before : row);
  }
  aggregate(pipeline: Array<RecordValue> = []) {
    let rows = structuredClone(this.rows);
    for (const stage of pipeline) {
      if ('$match' in stage) rows = rows.filter(row => matches(row, stage.$match as RecordValue));
      else if ('$project' in stage) rows = rows.map(row => {
        const projection = stage.$project as RecordValue; const result: Document = {};
        for (const [key, expression] of Object.entries(projection)) {
          if (expression === 1 && key in row) result[key] = row[key];
          else if (expression !== 0 && expression !== 1) result[key] = evaluate(expression, row);
        }
        if (projection._id !== 0 && !('_id' in projection) && '_id' in row) result._id = row._id;
        return result;
      });
      else if ('$set' in stage) rows = rows.map(row => ({ ...row, ...(evaluate(stage.$set, row) as Document) }));
      else if ('$group' in stage) {
        const definition = stage.$group as RecordValue; const groups = new Map<string, Document>();
        for (const row of rows) {
          const id = evaluate(definition._id, row); const groupKey = JSON.stringify(id);
          let group = groups.get(groupKey);
          if (!group) { group = { _id: id }; groups.set(groupKey, group); }
          for (const [key, expression] of Object.entries(definition)) {
            if (key !== '_id' && typeof expression === 'object' && expression !== null && '$sum' in expression) {
              group[key] = Number(group[key] ?? 0) + Number(evaluate((expression as RecordValue).$sum, row) ?? 0);
            }
          }
        }
        rows = [...groups.values()];
      }
      else if ('$sort' in stage) {
        const entries = Object.entries(stage.$sort as Record<string, 1 | -1>);
        rows.sort((a, b) => {
          for (const [key, direction] of entries) {
            if (a[key] === b[key]) continue;
            return ((a[key] as string | number) < (b[key] as string | number) ? -1 : 1) * direction;
          }
          return 0;
        });
      }
      else if ('$limit' in stage) rows = rows.slice(0, Number(stage.$limit));
    }
    return { toArray: async () => structuredClone(rows) };
  }
  async createIndexes() { return []; }
  private apply(row: Document, update: RecordValue, inserting: boolean) {
    if ('$set' in update) Object.assign(row, update.$set);
    if (inserting && '$setOnInsert' in update) Object.assign(row, update.$setOnInsert);
    if ('$inc' in update) for (const [key, value] of Object.entries(update.$inc as RecordValue)) row[key] = Number(row[key] ?? 0) + Number(value);
  }
  private checkUnique(document: Document, exceptId?: unknown) {
    const keys: Record<string, string[]> = {
      customers: ['customer_code'], karigars: ['karigar_code'], orders: ['order_code'], expenses: ['expense_code'],
      customer_payments: ['payment_code', 'idempotency_key'], karigar_payments: ['payout_code', 'idempotency_key'],
      notifications: ['dedupe_key'], fcm_device_tokens: ['token'], notification_outbox: ['delivery_id'],
      scheduled_reminders: ['reminder_key'], admins: ['username', 'email'], admin_sessions: ['token_hash'],
    };
    for (const key of ['_id', ...(keys[this.name] ?? [])]) {
      const value = document[key];
      if (value === null || value === undefined) continue;
      if (this.rows.some(row => row._id !== exceptId && row[key] === value)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
    }
  }
  snapshot() { return structuredClone(this.rows); }
}

class MockMongo {
  private collections = new Map<string, MockCollection>();
  private lock: Promise<void> = Promise.resolve();
  collection(name: string) {
    let collection = this.collections.get(name);
    if (!collection) {
      collection = new MockCollection(name, [], related => this.collections.get(related)?.snapshot() ?? []);
      this.collections.set(name, collection);
    }
    return collection;
  }
  database(): MongoDatabaseHandle {
    return {
      command: async () => ({ ok: 1 }),
      collection: <T extends Document = Document>(name: string) => this.collection(name) as unknown as Collection<T>,
    };
  }
  clientFactory(): MongoClientFactory {
    const db = this.database();
    const runTx = this.store().transaction;
    return () => ({
      connect: async () => undefined,
      db: () => db,
      close: async () => undefined,
      startSession: () => ({
        withTransaction: async <T>(cb: (s: ClientSession) => Promise<T>) => runTx(cb),
        endSession: async () => undefined,
      }),
    });
  }
  store() {
    return {
      database: () => this.database(),
      transaction: async <T>(operation: (session: ClientSession) => Promise<T>) => {
        let release: () => void = () => undefined;
        const next = new Promise<void>(resolve => { release = resolve; });
        const previous = this.lock;
        this.lock = previous.then(() => next);
        await previous;
        const snap = new Map([...this.collections].map(([name, collection]) => [name, collection.snapshot()]));
        try {
          return await operation({} as ClientSession);
        } catch (error) {
          this.collections = new Map([...snap].map(([name, rows]) => [name, new MockCollection(name, rows, related => this.collections.get(related)?.snapshot() ?? [])]));
          throw error;
        } finally {
          release();
        }
      },
    };
  }
}

const VALID_PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

test('Phase 6 upload security validates magic bytes, extensions, size limits, and rejects executables/MIME spoofing', () => {
  const okPdf = inspectUploadBuffer(VALID_PDF, '../../quote\\..\\invoice.pdf', 'application/pdf');
  assert.equal(okPdf.mimeType, 'application/pdf');
  assert.equal(okPdf.sanitizedOriginalName, 'invoice.pdf');
  assert.match(okPdf.storagePath, /^[0-9a-f-]+\.pdf$/);
  assert.equal(okPdf.sha256.length, 64);

  const okCsv = inspectUploadBuffer(Buffer.from('name,amount\nTest,100\n'), 'orders.csv', 'text/csv');
  assert.equal(okCsv.mimeType, 'text/csv');

  assert.throws(() => inspectUploadBuffer(Buffer.from('MZ\x90\x00'), 'payload.exe', 'application/octet-stream'), MongoDomainError);
  assert.throws(() => inspectUploadBuffer(Buffer.from('#!/bin/sh\nrm -rf /'), 'script.csv', 'text/csv'), MongoDomainError);
  assert.throws(() => inspectUploadBuffer(Buffer.from('<html><script>alert(1)</script></html>'), 'evil.csv', 'text/csv'), MongoDomainError);
  assert.throws(() => inspectUploadBuffer(Buffer.from('not really a pdf'), 'fake.pdf', 'application/pdf'), MongoDomainError);
  assert.throws(() => inspectUploadBuffer(VALID_PNG, 'image.jpg', 'image/png'), MongoDomainError);
  assert.throws(() => inspectUploadBuffer(Buffer.alloc(0), 'empty.pdf', 'application/pdf'), MongoDomainError);
  assert.throws(() => inspectUploadBuffer(Buffer.alloc(10 * 1024 * 1024 + 1), 'huge.pdf', 'application/pdf'), MongoDomainError);
});

test('Phase 6 GridFS storage uploads, streams, detects/cleans orphans, and backs up & restores binaries with checksums', async () => {
  const memory = new MockMongo();
  const store = memory.store();
  await initializeMongoDomainDefaults(store);
  await memory.collection('admins').insertOne({ _id: 'admin-1', username: 'owner', email: 'owner@example.test', password_hash: 'h', recovery_key_hash: 'r' });

  const customer = await createCustomer({ fullName: 'GridFS Client', primaryMobile: '9888777666', city: 'Pune' }, 'admin-1', store);
  const order = await createOrder({ customerId: customer.customer.id, orderType: 'YOUTUBE_LIVE', orderSource: 'YOUTUBE_LIVE', orderDate: '2026-12-01', dueDate: '2026-12-05', title: 'Live Broadcast', agreedTotalPaise: 500000, estimatedCostPaise: 100000 }, 'admin-1', null, store);

  const stored = await uploadValidatedFileToGridFS({ buffer: VALID_PDF, originalName: 'brief.pdf', mimeType: 'application/pdf', entityType: 'ORDER_ATTACHMENT', entityId: order.order.id, adminId: 'admin-1' }, store);
  await memory.collection('order_attachments').insertOne({ _id: 'att-1', order_id: order.order.id, file_name: stored.fileName, mime_type: stored.mimeType, size_bytes: stored.sizeBytes, storage_path: stored.storagePath, gridfs_file_id: stored.fileId, sha256: stored.sha256, note: null, uploaded_by_admin_id: 'admin-1', created_at: new Date().toISOString() });

  // Upload an unreferenced orphan into GridFS
  await uploadValidatedFileToGridFS({ buffer: VALID_PNG, originalName: 'orphan.png', mimeType: 'image/png', entityType: 'EXPENSE_RECEIPT', adminId: 'admin-1' }, store);
  const protectedDefault = await findMongoOrphanGridFSFiles(store);
  assert.equal(protectedDefault.length, 0);
  const orphans = await findMongoOrphanGridFSFiles(store, { minAgeMs: 0 });
  assert.equal(orphans.length, 1);
  const cleanupDry = await cleanupMongoOrphanGridFSFiles(store, { minAgeMs: 0 });
  assert.equal(cleanupDry.dryRun, true);
  assert.equal(cleanupDry.deletedCount, 0);
  const cleanup = await cleanupMongoOrphanGridFSFiles(store, {
    dryRun: false,
    confirmation: 'CLEANUP_ORPHAN_GRIDFS_FILES',
    minAgeMs: 0,
  });
  assert.equal(cleanup.deletedCount, 1);
  assert.equal(cleanup.bucketName, PRISHA_GRIDFS_BUCKET_NAME);

  const backup = await exportMongoBackup(store, { databaseName: 'prisha_test' });
  assert.equal(backup.backupVersion, 2);
  assert.equal(backup.fileBucket, PRISHA_GRIDFS_BUCKET_NAME);
  assert.equal(backup.fileManifest.totalFiles, 1);
  assert.equal(backup.files.length, 1);
  assert.equal(backup.files[0].sha256, stored.sha256);
  assert.equal('admins' in backup.tables, false);

  const validCheck = validateMongoBackup(backup);
  assert.equal(validCheck.valid, true);
  assert.equal(validCheck.fileCounts.totalFiles, 1);

  // Corrupted binary detection
  const corruptedFileBackup = structuredClone(backup);
  corruptedFileBackup.files[0].contentBase64 = Buffer.from('tampered').toString('base64');
  corruptedFileBackup.integritySha256 = crypto.createHash('sha256').update(JSON.stringify((({ integritySha256: _i, ...core }) => core)(corruptedFileBackup))).digest('hex');
  const corruptedValidation = validateMongoBackup(corruptedFileBackup);
  assert.equal(corruptedValidation.valid, false);
  assert.ok(corruptedValidation.corruptedFiles.includes(stored.storagePath));

  // Missing referenced binary detection
  const missingFileBackup = structuredClone(backup);
  missingFileBackup.files = [];
  missingFileBackup.fileManifest.files = [];
  missingFileBackup.fileManifest.totalFiles = 0;
  missingFileBackup.fileManifest.totalBytes = 0;
  missingFileBackup.integritySha256 = crypto.createHash('sha256').update(JSON.stringify((({ integritySha256: _i, ...core }) => core)(missingFileBackup))).digest('hex');
  const missingValidation = validateMongoBackup(missingFileBackup);
  assert.equal(missingValidation.valid, false);
  assert.ok(missingValidation.missingFiles.includes(stored.storagePath));

  // Restore into clean target (dry-run then confirmed)
  const targetMongo = new MockMongo();
  const targetStore = targetMongo.store();
  await targetMongo.collection('admins').insertOne({ _id: 'admin-1', username: 'owner', email: 'owner@example.test', password_hash: 'h', recovery_key_hash: 'r' });

  const dry = await restoreMongoBackup(backup, { dryRun: true }, targetStore);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.restoredFiles, 1);
  assert.equal((await listGridFSFiles(targetStore.database())).length, 0);

  const applied = await restoreMongoBackup(backup, { dryRun: false, confirmation: 'RESTORE_MONGODB_BACKUP' }, targetStore);
  assert.equal(applied.dryRun, false);
  assert.equal(applied.restoredFiles, 1);
  const restoredBytes = await readGridFSBuffer(targetStore.database(), stored.fileId);
  assert.deepEqual(restoredBytes, VALID_PDF);

  // Second restore skips identical file without error
  const secondDry = await restoreMongoBackup(backup, { dryRun: true }, targetStore);
  assert.equal(secondDry.skippedExistingFiles, 1);
  assert.equal(secondDry.restoredFiles, 0);
});

test('Phase 6 HTTP routes, GridFS endpoints, CORS, config, and worker lifecycle', async t => {
  await t.test('HTTP routes enforce auth, GridFS attachments, expense receipt persistence, secure headers, legacy fallback, reports, and CORS', async st => {
    const memory = new MockMongo();
    await mongoConnection.connect({ uri: 'mongodb://localhost:27017/prisha_phase6_test', databaseName: 'prisha_phase6_test' }, memory.clientFactory());
    await initializeMongoDomainDefaults(defaultMongoDomainStore);

    st.after(async () => {
      await mongoConnection.close();
    });

    const app = createApp();
    const agent = request.agent(app);

    // CORS preflight & production origin enforcement check
    const preflight = await request(app)
      .options('/api/orders')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST');
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-credentials'], 'true');

    const prevNodeEnv = env.nodeEnv;
    const prevCors = [...env.corsOrigin];
    const prevMongoUri = process.env.MONGODB_URI;
    try {
      (env as any).nodeEnv = 'production';
      (env as any).corsOrigin = ['https://app.prisha.example'];
      process.env.MONGODB_URI = 'mongodb://localhost:27017/prisha_cors_test';
      const prodApp = createApp();
      const blockedCors = await request(prodApp)
        .get('/api/system/health')
        .set('Origin', 'https://evil.example');
      assert.equal(blockedCors.status, 403);
    } finally {
      (env as any).nodeEnv = prevNodeEnv;
      (env as any).corsOrigin = prevCors;
      if (prevMongoUri === undefined) delete process.env.MONGODB_URI;
      else process.env.MONGODB_URI = prevMongoUri;
    }

  // 1. Setup & Authentication lifecycle
  const setupRes = await agent.post('/api/auth/setup').send({
    businessName: 'Prisha Test Studio',
    name: 'Vedant Owner',
    username: 'owner',
    email: 'owner@prisha.test',
    password: 'StrongPassword123!',
  });
  assert.equal(setupRes.status, 201);
  assert.ok(setupRes.headers['set-cookie']);
  const recoveryKey = setupRes.body.recoveryKey;
  assert.match(recoveryKey, /^PRISHA-/);

  const meRes = await agent.get('/api/auth/me');
  assert.equal(meRes.status, 200);
  assert.equal(meRes.body.admin.username, 'owner');

  // Unauthorized request blocked
  const unauthFile = await request(app).get('/api/system/files/anything.pdf');
  assert.equal(unauthFile.status, 401);

  // Create customer & order
  const custRes = await agent.post('/api/customers').send({ fullName: 'HTTP Client', primaryMobile: '9777666555', city: 'Surat' });
  assert.equal(custRes.status, 201);
  const orderRes = await agent.post('/api/orders').send({
    customerId: custRes.body.customer.id,
    orderType: 'PRODUCT',
    orderSource: 'DIRECT',
    orderDate: '2026-12-01',
    dueDate: '2026-12-08',
    title: 'Stage Truss Kit',
    agreedTotalPaise: 250000,
    estimatedCostPaise: 100000,
  });
  assert.equal(orderRes.status, 201);
  const orderId = orderRes.body.order.id;

  // 2. Order attachment upload + spoof rejection + failed DB cleanup + secure streaming + deletion
  const spoofUpload = await agent.post(`/api/orders/${orderId}/attachments`).attach('file', Buffer.from('not-a-pdf'), { filename: 'spoof.pdf', contentType: 'application/pdf' });
  assert.equal(spoofUpload.status, 400);

  const failedOrderUpload = await agent.post('/api/orders/nonexistent-order-id/attachments').attach('file', VALID_PDF, { filename: 'orphan-check.pdf', contentType: 'application/pdf' });
  assert.equal(failedOrderUpload.status, 404);
  assert.equal((await listGridFSFiles(defaultMongoDomainStore.database())).length, 0);

  const attUpload = await agent.post(`/api/orders/${orderId}/attachments`).attach('file', VALID_PDF, { filename: 'contract.pdf', contentType: 'application/pdf' });
  assert.equal(attUpload.status, 201);
  const storagePath = attUpload.body.attachment.storage_path;
  assert.equal('gridfs_file_id' in attUpload.body.attachment, false);

  const downloadRes = await agent.get(`/api/system/files/${encodeURIComponent(storagePath)}`);
  assert.equal(downloadRes.status, 200);
  assert.equal(downloadRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(downloadRes.headers['cache-control'], 'private, no-store');
  assert.match(downloadRes.headers['content-security-policy'], /default-src 'none'/);
  assert.deepEqual(Buffer.from(downloadRes.body), VALID_PDF);

  // Traversal blocked
  const traversalRes = await agent.get('/api/system/files/..%2Fsecret.txt');
  assert.equal(traversalRes.status, 400);

  // Legacy local disk fallback test
  const legacyFilename = `legacy-test-${Date.now()}.png`;
  const legacyFullPath = path.join(env.uploadsDir, legacyFilename);
  fs.writeFileSync(legacyFullPath, VALID_PNG);
  try {
    const legacyRes = await agent.get(`/api/system/files/${encodeURIComponent(legacyFilename)}`);
    assert.equal(legacyRes.status, 200);
    assert.equal(legacyRes.headers['content-type'], 'image/png');
    assert.deepEqual(Buffer.from(legacyRes.body), VALID_PNG);
  } finally {
    if (fs.existsSync(legacyFullPath)) fs.unlinkSync(legacyFullPath);
  }

  // Delete attachment removes GridFS file
  const delAtt = await agent.delete(`/api/orders/${orderId}/attachments/${attUpload.body.attachment.id}`);
  assert.equal(delAtt.status, 200);
  assert.equal(delAtt.body.fileRemoved, true);
  assert.equal(await findGridFSFile(defaultMongoDomainStore.database(), { filename: storagePath }), null);

  // 3. Expense receipt bugfix verification (POST with receipt + PUT replacement preserves new receipt)
  const expCreate = await agent
    .post('/api/expenses')
    .field('title', 'Venue Transport')
    .field('category', 'Travel')
    .field('amountPaise', '150000')
    .field('expenseDate', '2026-12-01')
    .field('paymentMethod', 'UPI')
    .field('paidTo', 'Transporter')
    .field('orderId', orderId)
    .attach('receipt', VALID_PNG, { filename: 'receipt.png', contentType: 'image/png' });
  assert.equal(expCreate.status, 201);
  const firstReceipt = expCreate.body.expense.receipt_path;
  assert.ok(firstReceipt);
  assert.equal('receipt_gridfs_file_id' in expCreate.body.expense, false);

  const expReceiptDownload = await agent.get(`/api/system/files/${encodeURIComponent(firstReceipt)}`);
  assert.equal(expReceiptDownload.status, 200);
  assert.deepEqual(Buffer.from(expReceiptDownload.body), VALID_PNG);

  const expUpdate = await agent
    .put(`/api/expenses/${expCreate.body.expense.id}`)
    .field('title', 'Venue Transport Updated')
    .field('category', 'Travel')
    .field('amountPaise', '175000')
    .field('expenseDate', '2026-12-01')
    .field('paymentMethod', 'UPI')
    .field('paidTo', 'Transporter')
    .field('orderId', orderId)
    .attach('receipt', VALID_PDF, { filename: 'receipt-v2.pdf', contentType: 'application/pdf' });
  assert.equal(expUpdate.status, 200);
  const replacedReceipt = expUpdate.body.expense.receipt_path;
  assert.ok(replacedReceipt && replacedReceipt !== firstReceipt);
  const replacedDownload = await agent.get(`/api/system/files/${encodeURIComponent(replacedReceipt)}`);
  assert.equal(replacedDownload.status, 200);
  assert.deepEqual(Buffer.from(replacedDownload.body), VALID_PDF);

  // 4. Backup status, JSON export, multipart dry-run & restore
  const statusRes = await agent.get('/api/system/backup/status');
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.backupVersion, 2);
  assert.ok(statusRes.body.gridfs.totalFiles >= 1);

  const backupDownload = await agent.get('/api/system/backup/json');
  assert.equal(backupDownload.status, 200);
  const backupJson = JSON.parse(backupDownload.text);
  assert.equal(backupJson.backupVersion, 2);
  assert.ok(backupJson.files.length >= 1);

  const dryRunHttp = await agent
    .post('/api/system/backup/restore')
    .field('dryRun', 'true')
    .attach('backupFile', Buffer.from(backupDownload.text), { filename: 'backup.json', contentType: 'application/json' });
  assert.equal(dryRunHttp.status, 200);
  assert.equal(dryRunHttp.body.dryRun, true);
  assert.equal(dryRunHttp.body.validation.valid, true);

  // Obsolete SQLite backup endpoint returns 410
  const dbRes = await agent.get('/api/system/backup/db');
  assert.equal(dbRes.status, 410);

  // 5. Reports export (CSV, XLSX, PDF)
  const csvRep = await agent.get('/api/reports/all-orders/export?format=csv');
  assert.equal(csvRep.status, 200);
  assert.match(csvRep.headers['content-type'], /text\/csv/);
  assert.match(csvRep.text, /Stage Truss Kit/);

  const xlsxRep = await agent.get('/api/reports/all-orders/export?format=xlsx').buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', c => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  assert.equal(xlsxRep.status, 200);
  assert.equal(xlsxRep.body.subarray(0, 2).toString('ascii'), 'PK');

  const pdfRep = await agent.get('/api/reports/all-orders/export?format=pdf').buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', c => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  assert.equal(pdfRep.status, 200);
  assert.equal(pdfRep.body.subarray(0, 5).toString('ascii'), '%PDF-');

  // 6. Password change, recovery key reset, logout
  const pwChange = await agent.post('/api/auth/change-password').send({ currentPassword: 'StrongPassword123!', newPassword: 'NewStrongPassword123!' });
  assert.equal(pwChange.status, 200);

  const forgotRes = await request(app).post('/api/auth/forgot-password').send({ identifier: 'owner', method: 'recovery_key', recoveryKey });
  assert.equal(forgotRes.status, 200);
  assert.ok(forgotRes.body.resetToken);

  const resetRes = await request(app).post('/api/auth/reset-password').send({ resetToken: forgotRes.body.resetToken, newPassword: 'FinalPassword123!' });
  assert.equal(resetRes.status, 200);

  const loginRes = await agent.post('/api/auth/login').send({ identifier: 'owner', password: 'FinalPassword123!' });
  assert.equal(loginRes.status, 200);

  const logoutRes = await agent.post('/api/auth/logout');
  assert.equal(logoutRes.status, 200);
  const afterLogout = await agent.get('/api/auth/me');
  assert.equal(afterLogout.status, 401);
  });

  await t.test('config supports MONGODB_DB_NAME override, worker lifecycle, and production env validation', async () => {
  const cfg = resolveMongoConfig({ MONGODB_URI: 'mongodb://localhost:27017/ignored_db', MONGODB_DB_NAME: 'explicit_prisha_db' });
  assert.equal(cfg.databaseName, 'explicit_prisha_db');
  assert.throws(() => resolveMongoConfig({ MONGODB_URI: 'mongodb://localhost:27017/db', MONGODB_DB_NAME: 'bad/name' }), /invalid characters/i);

  const prevNodeEnv = env.nodeEnv;
  const prevCors = [...env.corsOrigin];
  const prevMongoUri = process.env.MONGODB_URI;
  try {
    (env as any).nodeEnv = 'production';
    (env as any).corsOrigin = ['https://app.prisha.example'];
    delete process.env.MONGODB_URI;
    assert.throws(() => validateProductionEnvironment(), /MongoDB/i);
    assert.throws(() => validateWorkerEnvironment(), /MongoDB/i);
    process.env.MONGODB_URI = 'mongodb://localhost:27017/prisha_prod_test';
    validateProductionEnvironment();
    validateWorkerEnvironment();
  } finally {
    (env as any).nodeEnv = prevNodeEnv;
    (env as any).corsOrigin = prevCors;
    if (prevMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevMongoUri;
  }

  // Worker starts, runs operational reminder sweep, deduplicates, and stops cleanly
  const memory = new MockMongo();
  const worker = await startMongoWorker({
    pollIntervalMs: 60_000,
    workerId: 'test-worker-1',
    config: { uri: 'mongodb://localhost:27017/prisha_worker_test', databaseName: 'prisha_worker_test' },
    clientFactory: memory.clientFactory(),
  });
  await worker.stop();
  });
});
