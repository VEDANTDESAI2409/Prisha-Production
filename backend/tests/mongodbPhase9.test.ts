import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ClientSession, Collection, Document } from 'mongodb';
import request from 'supertest';
import { createApp } from '../src/app';
import { MongoConfigurationError } from '../src/db/mongo/config';
import type { MongoDatabaseHandle } from '../src/db/mongo/connection';
import { ensureSrvDnsServers } from '../src/db/mongo/dnsSupport';
import { normalizeMongoError } from '../src/db/mongo/errors';
import { MONGO_COLLECTIONS } from '../src/db/mongo/collections';
import { assertSafeTestDatabaseOwnership, PRISHA_TEST_DB_PREFIX, resolveIsolatedTestEnvironment } from '../src/db/mongo/testIsolation';
import { MongoDomainError, normalizeDomainWriteError } from '../src/db/mongo/domains/common';
import { createMongoCustomerPayment, createMongoExpense, createMongoKarigarPayment, getMongoBusinessFinancialSummary, getMongoCustomerLedger, getMongoKarigarFinancialSummary, getMongoOrderFinancials, reverseMongoCustomerPayment, reverseMongoKarigarPayment } from '../src/db/mongo/domains/finance';
import { createCustomer } from '../src/db/mongo/domains/customers';
import { createKarigar } from '../src/db/mongo/domains/karigars';
import { bulkMarkAttendance } from '../src/db/mongo/domains/attendance';
import { createKarigarAssignments } from '../src/db/mongo/domains/assignments';
import { createOrder, changeOrderStatus } from '../src/db/mongo/domains/orders';
import { createMaterial, recordMaterialMovement } from '../src/db/mongo/domains/materials';
import { getMongoReport } from '../src/db/mongo/domains/reports';
import { initializeMongoDomainDefaults } from '../src/db/mongo/domains/settings';
import { todayIST } from '../src/utils/dates';

type RecordValue = Record<string, unknown>;

function readPath(document: Document, pathName: string): unknown {
  return pathName.split('.').reduce<unknown>((value, part) => {
    if (Array.isArray(value)) return value.map(item => (item && typeof item === 'object' ? (item as Document)[part] : undefined));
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
    if (op === '$in' && Array.isArray(expression)) { const c = evaluate(expression[0], document); const ch = evaluate(expression[1], document); return Array.isArray(ch) && ch.includes(c); }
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
    const actual = key.includes('.') ? readPath(document, key) : document[key];
    if (expected instanceof RegExp) { if (typeof actual !== 'string' || !expected.test(actual)) return false; continue; }
    if (expected && typeof expected === 'object' && !Array.isArray(expected) && !(expected instanceof Date)) {
      for (const [op, operand] of Object.entries(expected)) {
        if (op === '$type') { if (operand === 'string' && typeof actual !== 'string') return false; continue; }
        if (op === '$exists') { const exists = actual !== undefined && actual !== null; if (Boolean(operand) !== exists) return false; continue; }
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
  async countDocuments(filter: RecordValue = {}) { return this.rows.filter(row => matches(row, filter)).length; }
  async estimatedDocumentCount() { return this.rows.length; }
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
  async replaceOne(filter: RecordValue, replacement: Document, options: { upsert?: boolean } = {}) {
    const index = this.rows.findIndex(row => matches(row, filter));
    if (index < 0) return options.upsert ? this.insertOne(replacement) : { matchedCount: 0, modifiedCount: 0 };
    this.checkUnique(replacement, this.rows[index]._id);
    this.rows[index] = structuredClone(replacement);
    return { matchedCount: 1, modifiedCount: 1 };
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
      else if ('$lookup' in stage) {
        const lookup = stage.$lookup as { from: string; let?: Record<string, string>; pipeline: Array<RecordValue>; as: string };
        const foreign = this.lookupSource(lookup.from);
        rows = rows.map(row => {
          const vars = Object.fromEntries(Object.entries(lookup.let ?? {}).map(([k, v]) => [k, evaluate(v, row)]));
          const resolvedPipeline = JSON.parse(JSON.stringify(lookup.pipeline), (_k, val) =>
            typeof val === 'string' && val.startsWith('$$') ? vars[val.slice(2)] : val
          ) as Array<RecordValue>;
          const sub = new MockCollection(lookup.from, foreign, this.lookupSource).aggregate(resolvedPipeline);
          let matchedRows = foreign;
          // Evaluate sub pipeline synchronously via helper logic
          void sub;
          matchedRows = foreign.filter(item => {
            const m = resolvedPipeline.find(s => '$match' in s)?.$match as RecordValue | undefined;
            if (!m) return true;
            if ('$expr' in m) return Boolean(evaluate(m.$expr, item));
            return matches(item, m);
          });
          const grp = resolvedPipeline.find(s => '$group' in s)?.$group as RecordValue | undefined;
          if (grp) {
            const groups = new Map<string, Document>();
            for (const fRow of matchedRows) {
              const gid = evaluate(grp._id, fRow); const gk = JSON.stringify(gid);
              let g = groups.get(gk);
              if (!g) { g = { _id: gid }; groups.set(gk, g); }
              for (const [k, expr] of Object.entries(grp)) {
                if (k !== '_id' && typeof expr === 'object' && expr !== null && '$sum' in expr) {
                  g[k] = Number(g[k] ?? 0) + Number(evaluate((expr as RecordValue).$sum, fRow) ?? 0);
                }
              }
            }
            matchedRows = [...groups.values()];
          }
          return { ...row, [lookup.as]: matchedRows };
        });
      }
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
  private apply(row: Document, update: RecordValue, inserting: boolean) {
    if ('$set' in update) Object.assign(row, update.$set);
    if (inserting && '$setOnInsert' in update) Object.assign(row, update.$setOnInsert);
    if ('$inc' in update) for (const [key, value] of Object.entries(update.$inc as RecordValue)) row[key] = Number(row[key] ?? 0) + Number(value);
  }
  private checkUnique(document: Document, exceptId?: unknown) {
    const keys: Record<string, string[]> = {
      customers: ['customer_code'], karigars: ['karigar_code'], orders: ['order_code'], expenses: ['expense_code'],
      customer_payments: ['payment_code', 'idempotency_key'], karigar_payments: ['payout_code', 'idempotency_key'],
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

test('Phase 9 Stage B fail-closed test isolation rejects missing URI, fallback, production collision, and unowned drops', () => {
  // Missing MONGODB_TEST_URI must NEVER fall back to MONGODB_URI
  const disabled = resolveIsolatedTestEnvironment({
    MONGODB_URI: 'mongodb+srv://user:pass@prod.example.net/prisha_production',
  });
  assert.equal(disabled.enabled, false);
  assert.match(disabled.reason || '', /MONGODB_TEST_URI/i);

  // Matching MONGODB_URI without explicit isolated MONGODB_TEST_DB_NAME fails closed
  assert.throws(
    () =>
      resolveIsolatedTestEnvironment({
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/prisha_production',
        MONGODB_TEST_URI: 'mongodb+srv://user:pass@cluster.example.net/prisha_production',
      }),
    MongoConfigurationError
  );

  // Missing prisha_production_test_ prefix fails closed
  assert.throws(
    () =>
      resolveIsolatedTestEnvironment({
        MONGODB_TEST_URI: 'mongodb+srv://user:pass@cluster.example.net/custom_staging_db',
      }),
    MongoConfigurationError
  );

  // Matching production DB name fails closed even with same URI
  assert.throws(
    () =>
      resolveIsolatedTestEnvironment({
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/prisha_production',
        MONGODB_TEST_URI: 'mongodb+srv://test:pass@testcluster.example.net/prisha_production',
        MONGODB_TEST_DB_NAME: 'prisha_production',
      }),
    MongoConfigurationError
  );

  // Valid isolated config uses exact named test DBs by default so explicit database-scoped Atlas roles work cleanly
  const valid = resolveIsolatedTestEnvironment(
    {
      MONGODB_URI: 'mongodb+srv://prod:pass@cluster.example.net/prisha_production',
      MONGODB_TEST_URI: 'mongodb+srv://test:pass@testcluster.example.net/prisha_production_test_main',
    },
    { runId: 'abc123def456' }
  );
  assert.equal(valid.enabled, true);
  assert.equal(valid.databaseName, 'prisha_production_test_main');
  assert.equal(valid.restoreDatabaseName, 'prisha_production_test_restore');
  assert.notEqual(valid.databaseName, 'prisha_production');
  assert.notEqual(valid.databaseName, valid.restoreDatabaseName);

  // Explicit restore DB override & opt-in dynamic naming both remain guarded under prisha_production_test_
  const dynamic = resolveIsolatedTestEnvironment(
    {
      MONGODB_TEST_URI: 'mongodb+srv://test:pass@testcluster.example.net',
      MONGODB_TEST_DYNAMIC_NAMES: 'true',
    },
    { runId: 'abc123def456' }
  );
  assert.equal(dynamic.databaseName, 'prisha_production_test_main_abc123def456');
  assert.equal(dynamic.restoreDatabaseName, 'prisha_production_test_main_abc123def456_restore');

  // Ownership check blocks dropDatabase() on unowned or production databases
  assert.doesNotThrow(() =>
    assertSafeTestDatabaseOwnership(valid.databaseName!, valid.ownedDatabaseNames!, {})
  );
  assert.throws(
    () => assertSafeTestDatabaseOwnership('prisha_production', valid.ownedDatabaseNames!, {}),
    MongoConfigurationError
  );
  assert.throws(
    () => assertSafeTestDatabaseOwnership(`${PRISHA_TEST_DB_PREFIX}other_run`, valid.ownedDatabaseNames!, {}),
    MongoConfigurationError
  );
});

test('Phase 9 Stage D & H DNS concurrent serialization and WriteConflict 409 error normalization', async () => {
  // Concurrent default calls to ensureSrvDnsServers must serialize rather than racing
  const [r1, r2] = await Promise.all([
    ensureSrvDnsServers('mongodb://127.0.0.1:27017/prisha_test'),
    ensureSrvDnsServers('mongodb://127.0.0.1:27017/prisha_test'),
  ]);
  assert.equal(r1.reason, 'not_srv');
  assert.equal(r2.reason, 'not_srv');

  // Explicit override validates and skips fallback
  const applied: string[][] = [];
  const overrideRes = await ensureSrvDnsServers('mongodb+srv://u:p@cluster.example.net', {
    env: { MONGODB_DNS_SERVERS: 'invalid-ip, 1.1.1.1, 8.8.8.8, 1.1.1.1' },
    setServers: servers => { applied.push(servers); },
  });
  assert.equal(overrideRes.reason, 'explicit_override');
  assert.deepEqual(applied, [['1.1.1.1', '8.8.8.8']]);

  // WriteConflict (code 112) and TransientTransactionError map to 409 conflict instead of 500
  const writeConflict = normalizeMongoError({ code: 112 });
  assert.equal(writeConflict.kind, 'conflict');
  assert.throws(
    () => normalizeDomainWriteError({ code: 112 }),
    err => err instanceof MongoDomainError && err.statusCode === 409 && err.kind === 'conflict'
  );
  assert.throws(
    () => normalizeDomainWriteError({ errorLabels: ['TransientTransactionError'] }),
    err => err instanceof MongoDomainError && err.statusCode === 409 && err.kind === 'conflict'
  );
});

test('Phase 9 Stage G & F integer-paise financial reconciliation (no double-counting) and all 23 report slugs', async () => {
  const store = new MockMongo().store();
  await initializeMongoDomainDefaults(store);
  const today = todayIST();

  const cust = await createCustomer(
    { fullName: 'Tanish Accounting Client', primaryMobile: '9876500111', city: 'Surat' },
    'admin-1',
    store
  );

  // Daily wage + Fixed per order + Custom karigars
  const dailyKarigar = await createKarigar(
    { fullName: 'Ramesh Daily', mobile: '9876500221', skills: ['Setup'], workCategory: 'Stage', joiningDate: today, paymentType: 'DAILY_WAGE', defaultRatePaise: 100000 },
    'admin-1',
    store
  );
  const fixedKarigar = await createKarigar(
    { fullName: 'Suresh Fixed', mobile: '9876500222', skills: ['Audio'], workCategory: 'Sound', joiningDate: today, paymentType: 'FIXED_PER_ORDER', defaultRatePaise: 350000 },
    'admin-1',
    store
  );
  const customKarigar = await createKarigar(
    { fullName: 'Mahesh Custom', mobile: '9876500223', skills: ['Lighting'], workCategory: 'Light', joiningDate: today, paymentType: 'CUSTOM', defaultRatePaise: 200000 },
    'admin-1',
    store
  );

  // Order 1: Active YouTube Live Order, agreed = 10,000 INR (1,000,000 paise), advance = 300,000 paise
  const order1 = await createOrder(
    {
      customerId: cust.customer.id,
      orderType: 'YOUTUBE_LIVE',
      orderSource: 'YOUTUBE_LIVE',
      orderDate: today,
      dueDate: today,
      title: 'Live Broadcast Package',
      agreedTotalPaise: 1000000,
      estimatedCostPaise: 400000,
      advanceReceivedPaise: 300000,
      advancePaymentMethod: 'UPI',
      ytLiveSessionName: 'Diwali Live',
    },
    'admin-1',
    null,
    store
  );

  // Cancelled Order 2: agreed = 500,000 paise -> MUST contribute 0 to billed revenue & pending receivables
  const order2 = await createOrder(
    {
      customerId: cust.customer.id,
      orderType: 'PRODUCT',
      orderSource: 'DIRECT',
      orderDate: today,
      dueDate: today,
      title: 'Cancelled Backdrop',
      agreedTotalPaise: 500000,
      estimatedCostPaise: 100000,
    },
    'admin-1',
    null,
    store
  );
  await changeOrderStatus(order2.order.id, { status: 'CANCELLED', cancelReason: 'Client postponed' }, 'admin-1', null, store);

  // Customer partial 200,000 + refund 50,000 + reversed payment 100,000 (net received on Order 1 = 300k + 200k - 50k = 450k)
  await createMongoCustomerPayment(
    { orderId: order1.order.id, paymentKind: 'PARTIAL', amountPaise: 200000, paymentDate: today, paymentMethod: 'UPI', idempotencyKey: 'p9-cpay-1' },
    'admin-1',
    store
  );
  // Idempotent duplicate retry must deduplicate cleanly
  const dupPay = await createMongoCustomerPayment(
    { orderId: order1.order.id, paymentKind: 'PARTIAL', amountPaise: 200000, paymentDate: today, paymentMethod: 'UPI', idempotencyKey: 'p9-cpay-1' },
    'admin-1',
    store
  );
  assert.equal(dupPay.deduplicated, true);

  await createMongoCustomerPayment(
    { orderId: order1.order.id, paymentKind: 'REFUND', amountPaise: 50000, paymentDate: today, paymentMethod: 'UPI' },
    'admin-1',
    store
  );
  const toReverseCust = await createMongoCustomerPayment(
    { orderId: order1.order.id, paymentKind: 'PARTIAL', amountPaise: 100000, paymentDate: today, paymentMethod: 'Cash' },
    'admin-1',
    store
  );
  await reverseMongoCustomerPayment(toReverseCust.payment.id, 'Entered on wrong receipt', 'admin-1', store);

  // Material stock IN 10 units @ 10,000 paise, ISSUED 5 (50,000), CONSUMED 3 (30,000), RETURNED_UNUSED 1 (10,000) -> 1 still issued out (10,000), 6 available
  const mat = await createMaterial(
    { name: 'LED Tape', category: 'Lighting Consumables', unit: 'meter', availableQty: 10, minStockLevel: 4, costPerUnitPaise: 10000 },
    { id: 'admin-1', name: 'Owner' },
    store
  );
  await recordMaterialMovement({ materialId: mat.material.id, orderId: order1.order.id, movementType: 'ISSUED', quantity: 5, movementDate: today, personName: 'Ramesh' }, store);
  await recordMaterialMovement({ materialId: mat.material.id, orderId: order1.order.id, movementType: 'CONSUMED', sourcePool: 'ISSUED', quantity: 3, movementDate: today, personName: 'Ramesh' }, store);
  await recordMaterialMovement({ materialId: mat.material.id, orderId: order1.order.id, movementType: 'RETURNED_UNUSED', sourcePool: 'ISSUED', quantity: 1, movementDate: today, personName: 'Ramesh' }, store);

  // Order expense (80,000) + Business overhead expense (40,000)
  await createMongoExpense({ title: 'Stage Transport', category: 'Travel', amountPaise: 80000, expenseDate: today, paymentMethod: 'Cash', paidTo: 'Carrier', orderId: order1.order.id }, 'admin-1', store);
  await createMongoExpense({ title: 'Studio Electricity', category: 'Other', amountPaise: 40000, expenseDate: today, paymentMethod: 'UPI', paidTo: 'Utility' }, 'admin-1', store);

  // Assignments: fixed 350,000 + custom 120,000 linked to Order 1 (date-staggered to avoid same-day schedule conflict cleanly)
  await createKarigarAssignments(
    {
      assignments: [
        { orderId: order1.order.id, karigarId: fixedKarigar.karigar.id, assignedDate: today, expectedCompletionDate: today, workDescription: 'Audio mix', paymentType: 'FIXED_PER_ORDER', agreedRatePaise: 350000 },
        { orderId: order1.order.id, karigarId: customKarigar.karigar.id, assignedDate: today, expectedCompletionDate: today, workDescription: 'Light rig', paymentType: 'CUSTOM', agreedRatePaise: 120000 },
      ],
    },
    'admin-1',
    null,
    store
  );

  // Attendance: Daily PRESENT (100,000) + Fixed karigar PRESENT must earn 0 daily attendance wage (no double counting!)
  await bulkMarkAttendance(
    {
      attendanceDate: today,
      allowUpdate: false,
      records: [
        { karigarId: dailyKarigar.karigar.id, status: 'PRESENT', orderId: order1.order.id },
        { karigarId: fixedKarigar.karigar.id, status: 'PRESENT', orderId: order1.order.id },
      ],
    },
    'admin-1',
    null,
    store
  );

  // Karigar payouts: pay fixed karigar 150,000 + pay & reverse 50,000 -> net paid = 150,000; payout does NOT inflate cost
  await createMongoKarigarPayment({ karigarId: fixedKarigar.karigar.id, orderId: order1.order.id, paymentKind: 'PARTIAL', amountPaise: 150000, paymentDate: today, paymentMethod: 'UPI', idempotencyKey: 'p9-kpay-1' }, 'admin-1', store);
  const dupKpay = await createMongoKarigarPayment({ karigarId: fixedKarigar.karigar.id, orderId: order1.order.id, paymentKind: 'PARTIAL', amountPaise: 150000, paymentDate: today, paymentMethod: 'UPI', idempotencyKey: 'p9-kpay-1' }, 'admin-1', store);
  assert.equal(dupKpay.deduplicated, true);
  const revKpay = await createMongoKarigarPayment({ karigarId: fixedKarigar.karigar.id, orderId: order1.order.id, paymentKind: 'PARTIAL', amountPaise: 50000, paymentDate: today, paymentMethod: 'Cash' }, 'admin-1', store);
  await reverseMongoKarigarPayment(revKpay.payout.id, 'Duplicate cheque', 'admin-1', store);

  // Independent expected integer-paise checks
  const orderFin = await getMongoOrderFinancials(order1.order.id, store);
  assert.ok(orderFin);
  assert.equal(orderFin.revenuePaise, 1000000);
  assert.equal(orderFin.receivedPaise, 450000);
  assert.equal(orderFin.pendingCustomerPaise, 550000);
  assert.equal(orderFin.materialConsumedCostPaise, 30000);
  assert.equal(orderFin.materialIssuedValuePaise, 10000);
  assert.equal(orderFin.orderExpensesPaise, 80000);
  assert.equal(orderFin.accruedKarigarLabourPaise, 570000); // 100k attendance + 350k fixed + 120k custom
  assert.equal(orderFin.karigarPaidForOrderPaise, 150000);
  assert.equal(orderFin.karigarPendingForOrderPaise, 420000);
  assert.equal(orderFin.totalOrderCostPaise, 680000); // 30k + 80k + 570k (payout NOT double-counted)
  assert.equal(orderFin.actualProfitPaise, 320000); // 1,000,000 - 680,000

  const bizFin = await getMongoBusinessFinancialSummary(today, today, store);
  assert.equal(bizFin.totalRevenuePaise, 1000000); // Cancelled order2 excluded
  assert.equal(bizFin.amountReceivedPaise, 450000);
  assert.equal(bizFin.pendingCustomerPaymentsPaise, 550000);
  assert.equal(bizFin.materialConsumedCostPaise, 30000);
  assert.equal(bizFin.orderExpensesPaise, 80000);
  assert.equal(bizFin.overheadExpensesPaise, 40000);
  assert.equal(bizFin.totalExpensesPaise, 150000);
  assert.equal(bizFin.karigarSalaryEarnedPaise, 570000);
  assert.equal(bizFin.karigarSalaryPaidPaise, 150000);
  assert.equal(bizFin.karigarSalaryPendingPaise, 420000);
  assert.equal(bizFin.totalBusinessCostPaise, 720000); // 150k expenses + 570k accrued salary
  assert.equal(bizFin.netProfitPaise, 280000); // 1,000,000 - 720,000

  const custLedger = await getMongoCustomerLedger(cust.customer.id, {}, store);
  assert.equal(custLedger.billedPaise, 1000000);
  assert.equal(custLedger.collectedPaise, 450000);
  assert.equal(custLedger.outstandingPaise, 550000);

  const fixedSummary = await getMongoKarigarFinancialSummary(fixedKarigar.karigar.id, store);
  assert.equal(fixedSummary.attendanceEarnedPaise, 0);
  assert.equal(fixedSummary.fixedOrderEarnedPaise, 350000);
  assert.equal(fixedSummary.totalPaidPaise, 150000);
  assert.equal(fixedSummary.pendingBalancePaise, 200000);

  // Verify ALL 23 report types implemented by getMongoReport execute cleanly
  const reportSlugs = [
    'all-orders', 'new-orders', 'confirmed-orders', 'in-progress-orders',
    'completed-orders', 'delivered-orders', 'cancelled-orders', 'overdue-orders',
    'expense-report', 'customer-payment-report', 'salary-report', 'karigar-report',
    'pending-payment-report', 'monthly-business-profit-loss', 'work-progress-report',
    'order-profit-loss', 'monthly-order-summary', 'customer-report',
    'attendance-report', 'material-usage-report', 'equipment-movement-report',
    'calendar-report', 'karigar-payment-report',
  ];
  for (const slug of reportSlugs) {
    const rep = await getMongoReport(slug, { startDate: today, endDate: today }, store);
    assert.equal(rep.reportType, slug);
    assert.ok(Array.isArray(rep.columns));
    assert.ok(Array.isArray(rep.rows));
  }

  // Unsupported report type throws MongoDomainError 400 validation instead of 500
  await assert.rejects(
    () => getMongoReport('non-existent-report', {}, store),
    err => err instanceof MongoDomainError && err.statusCode === 400 && err.kind === 'validation'
  );
});

test('Phase 9 Stage O & Q security: NoSQL operator injection blocked, deployment config invariants valid', async () => {
  const app = createApp();

  // NoSQL operator injection attempt on login endpoint fails 400 Zod validation (never queries Mongo with {$ne: ...})
  const injectionRes = await request(app)
    .post('/api/auth/login')
    .send({ identifier: { $ne: null }, password: { $gt: '' } });
  assert.equal(injectionRes.status, 400);
  assert.equal(injectionRes.body.error, 'Validation failed');

  // Verify collection registry & backup coverage remain intact
  assert.ok(MONGO_COLLECTIONS.includes('orders'));
  assert.ok(MONGO_COLLECTIONS.includes('expense_audit_logs'));

  // Deployment manifests exist and retain Render + Vercel security configuration
  const repoRoot = path.resolve(__dirname, '../..');
  const renderYaml = fs.readFileSync(path.join(repoRoot, 'render.yaml'), 'utf8');
  const vercelJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'frontend', 'vercel.json'), 'utf8'));
  const swJs = fs.readFileSync(path.join(repoRoot, 'frontend', 'public', 'sw.js'), 'utf8');

  assert.match(renderYaml, /healthCheckPath:\s*\/api\/system\/health/);
  assert.match(renderYaml, /startCommand:\s*npm run worker:mongodb/);
  assert.equal(vercelJson.outputDirectory, 'dist');
  assert.match(swJs, /url\.pathname\.startsWith\('\/api'\)/);
});
