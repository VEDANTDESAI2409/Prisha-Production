import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { MongoClient, ObjectId, type ClientSession, type Collection, type Db, type Document } from 'mongodb';
import request from 'supertest';
import { createApp } from '../src/app';
import { env, validateProductionEnvironment } from '../src/config/env';
import { mongoConnection, type MongoClientFactory, type MongoDatabaseHandle } from '../src/db/mongo/connection';
import { ensureSrvDnsServers } from '../src/db/mongo/dnsSupport';
import { validateMongoDeployment } from '../src/db/mongo/deploymentValidation';
import { assertSafeTestDatabaseOwnership, cleanupOwnedTestDatabase, resolveIsolatedTestEnvironment } from '../src/db/mongo/testIsolation';
import {
  BACKUP_CHECKSUM_ALGORITHM,
  exportMongoBackup,
  MAX_BACKUP_UPLOAD_BYTES,
  restoreMongoBackup,
  validateMongoBackup,
} from '../src/db/mongo/domains/backup';
import { defaultMongoDomainStore } from '../src/db/mongo/domains/common';
import {
  cleanupMongoOrphanGridFSFiles,
  findMongoOrphanGridFSFiles,
  inspectMongoOrphanGridFSFiles,
  ORPHAN_CLEANUP_CONFIRMATION,
  uploadValidatedFileToGridFS,
} from '../src/db/mongo/domains/files';
import { listMongoExpenseAudit } from '../src/db/mongo/domains/finance';
import { initializeMongoDomainDefaults } from '../src/db/mongo/domains/settings';
import {
  findGridFSFile,
  GRIDFS_INDEX_PLANS,
  initializeMongoGridFS,
  listGridFSFiles,
  PRISHA_GRIDFS_BUCKET_NAME,
  readGridFSBuffer,
  uploadBufferToGridFS,
} from '../src/db/mongo/gridfs';
import { INDEX_PLANS } from '../src/db/mongo/indexes';
import { resolveSessionCookieOptions } from '../src/middleware/auth';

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

function reorderObjectKeysReverse(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reorderObjectKeysReverse);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).reverse()) {
    out[key] = reorderObjectKeysReverse(record[key]);
  }
  return out;
}

const VALID_PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

test('Phase 7 cookie options, domain validation, CSRF origin guard, and desktop Bearer authentication', async () => {
  // 1. Cookie options across HTTP local, HTTPS cross-origin, custom domain, and same-origin proxy
  const fakeReq = (headers: Record<string, string>, secure = false) => ({
    secure,
    get: (name: string) => headers[name.toLowerCase()],
  }) as unknown as import('express').Request;

  const prevDomain = env.cookieDomain;
  const prevSameSite = env.cookieSameSite;
  const prevNodeEnv = env.nodeEnv;
  const prevCors = [...env.corsOrigin];
  const prevMongoUri = process.env.MONGODB_URI;
  try {
    (env as any).cookieDomain = '';
    (env as any).cookieSameSite = null;
    assert.deepEqual(resolveSessionCookieOptions(fakeReq({ host: '127.0.0.1:5000' })), {
      httpOnly: true, secure: false, sameSite: 'lax', path: '/',
    });
    assert.deepEqual(
      resolveSessionCookieOptions(fakeReq({ 'x-forwarded-proto': 'https', host: 'api.onrender.com', origin: 'https://app.vercel.app' })),
      { httpOnly: true, secure: true, sameSite: 'none', path: '/', partitioned: true }
    );
    (env as any).cookieDomain = '.prishaproduction.com';
    assert.deepEqual(
      resolveSessionCookieOptions(fakeReq({ 'x-forwarded-proto': 'https', host: 'api.prishaproduction.com', origin: 'https://app.prishaproduction.com' })),
      { httpOnly: true, secure: true, sameSite: 'lax', path: '/', domain: '.prishaproduction.com' }
    );

    // Invalid COOKIE_DOMAIN rejected in production validation
    (env as any).nodeEnv = 'production';
    (env as any).corsOrigin = ['https://app.prishaproduction.com'];
    process.env.MONGODB_URI = 'mongodb://localhost:27017/prisha_phase7_env';
    (env as any).cookieDomain = 'https://bad.domain';
    assert.throws(() => validateProductionEnvironment(), /COOKIE_DOMAIN/i);
    (env as any).cookieDomain = '.prishaproduction.com';
    validateProductionEnvironment();
  } finally {
    (env as any).cookieDomain = prevDomain;
    (env as any).cookieSameSite = prevSameSite;
    (env as any).nodeEnv = prevNodeEnv;
    (env as any).corsOrigin = prevCors;
    if (prevMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevMongoUri;
  }

  // 2. Desktop native Bearer token & CSRF origin guard over HTTP routes
  const memory = new MockMongo();
  await mongoConnection.connect({ uri: 'mongodb://localhost:27017/prisha_phase7_http', databaseName: 'prisha_phase7_http' }, memory.clientFactory());
  await initializeMongoDomainDefaults(defaultMongoDomainStore);
  try {
    const app = createApp();
    const setupRes = await request(app)
      .post('/api/auth/setup')
      .set('X-Client-Type', 'desktop-native')
      .send({
        businessName: 'Phase 7 Studio',
        name: 'Owner Admin',
        username: 'owner7',
        email: 'owner7@prisha.test',
        password: 'StrongPassword123!',
      });
    assert.equal(setupRes.status, 201);
    assert.ok(typeof setupRes.body.token === 'string' && setupRes.body.token.length >= 32);

    const token = setupRes.body.token as string;
    const meWithBearer = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    assert.equal(meWithBearer.status, 200);

    // Cookie-based mutation with Sec-Fetch-Site: cross-site and no CORS match -> blocked 403 by CSRF guard
    const csrfBlocked = await request(app)
      .post('/api/customers')
      .set('Cookie', `prisha_sid=${token}`)
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ fullName: 'CSRF Test', primaryMobile: '9888000111' });
    assert.equal(csrfBlocked.status, 403);

    // Logout revokes Bearer token too
    const logoutRes = await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${token}`);
    assert.equal(logoutRes.status, 200);
    const afterLogout = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    assert.equal(afterLogout.status, 401);
  } finally {
    await mongoConnection.close();
  }
});

test('Phase 7 expense receipt security blocks injection, supports atomic replacement rollback & receipt removal, and keeps order unlink intact', async () => {
  const memory = new MockMongo();
  await mongoConnection.connect({ uri: 'mongodb://localhost:27017/prisha_phase7_exp', databaseName: 'prisha_phase7_exp' }, memory.clientFactory());
  await initializeMongoDomainDefaults(defaultMongoDomainStore);

  try {
    const app = createApp();
    const agent = request.agent(app);

    await agent.post('/api/auth/setup').send({
      businessName: 'Expense Security Studio',
      name: 'Owner',
      username: 'owner_exp',
      email: 'exp@prisha.test',
      password: 'StrongPassword123!',
    });

    const cust = await agent.post('/api/customers').send({ fullName: 'Client E', primaryMobile: '9777555444' });
    const order = await agent.post('/api/orders').send({
      customerId: cust.body.customer.id,
      orderType: 'SERVICE',
      orderSource: 'DIRECT',
      orderDate: '2026-12-01',
      dueDate: '2026-12-05',
      title: 'Audio Setup',
      agreedTotalPaise: 200000,
      estimatedCostPaise: 50000,
    });
    const orderId = order.body.order.id;

    // 1. Create without receipt
    const noReceipt = await agent.post('/api/expenses').send({
      title: 'Cable Purchase',
      category: 'Material',
      amountPaise: 50000,
      expenseDate: '2026-12-02',
      paymentMethod: 'UPI',
      paidTo: 'Sound Mart',
      orderId,
    });
    assert.equal(noReceipt.status, 201);
    assert.equal(noReceipt.body.expense.receipt_path, null);

    // 2. Reject receiptPath / receiptGridfsFileId injection on POST & PUT
    const postInject = await agent.post('/api/expenses').send({
      title: 'Injected Path',
      category: 'Travel',
      amountPaise: 10000,
      expenseDate: '2026-12-02',
      paymentMethod: 'Cash',
      paidTo: 'Vendor',
      receiptPath: 'stolen.pdf',
    });
    assert.equal(postInject.status, 400);

    // 3. Create expense WITH valid receipt
    const withReceipt = await agent
      .post('/api/expenses')
      .field('title', 'Generator Fuel')
      .field('category', 'Fuel')
      .field('amountPaise', '120000')
      .field('expenseDate', '2026-12-02')
      .field('paymentMethod', 'UPI')
      .field('paidTo', 'Fuel Pump')
      .field('orderId', orderId)
      .attach('receipt', VALID_PNG, { filename: 'fuel.png', contentType: 'image/png' });
    assert.equal(withReceipt.status, 201);
    const expId = withReceipt.body.expense.id;
    const origPath = withReceipt.body.expense.receipt_path;
    assert.ok(origPath);

    const gridDoc = await findGridFSFile(defaultMongoDomainStore.database(), { filename: origPath });
    assert.ok(gridDoc);
    assert.equal(gridDoc.metadata.sha256, crypto.createHash('sha256').update(VALID_PNG).digest('hex'));

    // 4. Reject GridFS ID injection on PUT without destroying original receipt
    const putInject = await agent.put(`/api/expenses/${expId}`).send({
      title: 'Generator Fuel',
      category: 'Fuel',
      amountPaise: 120000,
      expenseDate: '2026-12-02',
      paymentMethod: 'UPI',
      paidTo: 'Fuel Pump',
      orderId,
      receiptGridfsFileId: '507f1f77bcf86cd799439011',
    });
    assert.equal(putInject.status, 400);
    assert.ok(await findGridFSFile(defaultMongoDomainStore.database(), { filename: origPath }));

    // 5. Reject invalid spoofed receipt on PUT and preserve original receipt + DB state
    const spoofReplace = await agent
      .put(`/api/expenses/${expId}`)
      .field('title', 'Generator Fuel')
      .field('category', 'Fuel')
      .field('amountPaise', '120000')
      .field('expenseDate', '2026-12-02')
      .field('paymentMethod', 'UPI')
      .field('paidTo', 'Fuel Pump')
      .attach('receipt', Buffer.from('<svg><script>alert(1)</script></svg>'), { filename: 'evil.pdf', contentType: 'application/pdf' });
    assert.equal(spoofReplace.status, 400);
    assert.equal((await listGridFSFiles(defaultMongoDomainStore.database())).length, 1);

    // 6. Failed DB update after file upload rolls back newly uploaded GridFS file & preserves original
    const beforeFiles = (await listGridFSFiles(defaultMongoDomainStore.database())).length;
    const failedOrderUpdate = await agent
      .put(`/api/expenses/${expId}`)
      .field('title', 'Generator Fuel')
      .field('category', 'Fuel')
      .field('amountPaise', '120000')
      .field('expenseDate', '2026-12-02')
      .field('paymentMethod', 'UPI')
      .field('paidTo', 'Fuel Pump')
      .field('orderId', 'nonexistent-order-id')
      .attach('receipt', VALID_PDF, { filename: 'rollback.pdf', contentType: 'application/pdf' });
    assert.equal(failedOrderUpdate.status, 404);
    assert.equal((await listGridFSFiles(defaultMongoDomainStore.database())).length, beforeFiles);

    // 7. Replace receipt AND simultaneously clear orderId -> '' ("General Business Overhead")
    const replaceAndUnlink = await agent
      .put(`/api/expenses/${expId}`)
      .field('title', 'Generator Fuel Overhead')
      .field('category', 'Fuel')
      .field('amountPaise', '130000')
      .field('expenseDate', '2026-12-02')
      .field('paymentMethod', 'UPI')
      .field('paidTo', 'Fuel Pump')
      .field('orderId', '')
      .field('description', '')
      .attach('receipt', VALID_PDF, { filename: 'bill-v2.pdf', contentType: 'application/pdf' });
    assert.equal(replaceAndUnlink.status, 200);
    assert.equal(replaceAndUnlink.body.expense.order_id, null);
    assert.equal(replaceAndUnlink.body.expense.description, null);
    const secondPath = replaceAndUnlink.body.expense.receipt_path;
    assert.notEqual(secondPath, origPath);

    // 8. Remove receipt explicitly -> clears active receipt_path while preserving audit trail & GridFS history
    const removeRes = await agent.put(`/api/expenses/${expId}`).send({
      title: 'Generator Fuel Overhead',
      category: 'Fuel',
      amountPaise: 130000,
      expenseDate: '2026-12-02',
      paymentMethod: 'UPI',
      paidTo: 'Fuel Pump',
      orderId: null,
      removeReceipt: true,
      editReason: 'Receipt detached',
    });
    assert.equal(removeRes.status, 200);
    assert.equal(removeRes.body.expense.receipt_path, null);

    // Audit history retains both original & replacement receipt references
    const audits = await listMongoExpenseAudit(expId);
    assert.equal(audits.auditLogs.length, 3);
    assert.ok(audits.auditLogs.some(l => l.previous_json.includes(origPath)));
    assert.ok(audits.auditLogs.some(l => l.previous_json.includes(secondPath)));

    // 9. Orphan inspection MUST NOT classify audit-referenced receipts as orphans!
    const orphansMin0 = await findMongoOrphanGridFSFiles(defaultMongoDomainStore, { minAgeMs: 0 });
    assert.equal(orphansMin0.length, 0);

    // Default cleanup endpoint is non-destructive dry-run and requires confirmation
    const orphanHttpDry = await agent.post('/api/system/files/cleanup-orphans').send({});
    assert.equal(orphanHttpDry.status, 200);
    assert.equal(orphanHttpDry.body.dryRun, true);
    assert.equal(orphanHttpDry.body.deletedCount, 0);
  } finally {
    await mongoConnection.close();
  }
});

test('Phase 7 backup canonical determinism, filename/_id conflict safety, rollback isolation, and orphan fail-closed checks', async () => {
  const sourceMongo = new MockMongo();
  const sourceStore = sourceMongo.store();
  await initializeMongoDomainDefaults(sourceStore);
  await sourceMongo.collection('admins').insertOne({ _id: 'admin-1', username: 'owner', email: 'owner@example.test', password_hash: 'h', recovery_key_hash: 'r' });

  const stored = await uploadValidatedFileToGridFS({
    buffer: VALID_PDF,
    originalName: 'order-doc.pdf',
    mimeType: 'application/pdf',
    entityType: 'ORDER_ATTACHMENT',
    adminId: 'admin-1',
  }, sourceStore);
  const oidHex = new ObjectId().toHexString();
  assert.match(stored.fileId, /^[a-f0-9]{24}$/);
  assert.equal(oidHex.length, 24);

  await sourceMongo.collection('order_attachments').insertOne({
    _id: 'att-1',
    order_id: 'ord-1',
    file_name: stored.fileName,
    mime_type: stored.mimeType,
    size_bytes: stored.sizeBytes,
    storage_path: stored.storagePath,
    gridfs_file_id: stored.fileId,
    sha256: stored.sha256,
    note: null,
    uploaded_by_admin_id: 'admin-1',
    created_at: new Date().toISOString(),
  });

  const backup = await exportMongoBackup(sourceStore, { databaseName: 'prisha_src' });
  assert.equal(backup.checksumAlgorithm, BACKUP_CHECKSUM_ALGORITHM);
  assert.equal(MAX_BACKUP_UPLOAD_BYTES, 50 * 1024 * 1024);

  // Reordering every object key recursively produces the SAME canonical digest & passes validation
  const reordered = reorderObjectKeysReverse(backup);
  assert.equal(validateMongoBackup(reordered).valid, true);

  // Target GridFS with DIFFERENT _id but SAME filename + hash must FAIL deterministically (never silently skip & dangle IDs)
  const conflictTarget = new MockMongo();
  const conflictStore = conflictTarget.store();
  await conflictTarget.collection('admins').insertOne({ _id: 'admin-1', username: 'owner', email: 'owner@example.test', password_hash: 'h', recovery_key_hash: 'r' });
  await uploadBufferToGridFS(conflictStore.database(), {
    fileId: new ObjectId().toHexString(), // different ObjectId
    filename: stored.storagePath,        // same filename
    contentType: 'application/pdf',
    buffer: VALID_PDF,
  });

  const conflictDry = await restoreMongoBackup(backup, { dryRun: true }, conflictStore);
  assert.equal(conflictDry.validation.valid, false);
  assert.match(conflictDry.validation.errors[0], /different id/i);

  // Failed restore rollback removes ONLY files created during that attempt, keeping pre-existing files
  const rollbackTarget = new MockMongo();
  const rollbackStore = rollbackTarget.store();
  await rollbackTarget.collection('admins').insertOne({ _id: 'admin-1', username: 'owner', email: 'owner@example.test', password_hash: 'h', recovery_key_hash: 'r' });
  const preExisting = await uploadBufferToGridFS(rollbackStore.database(), {
    fileId: new ObjectId().toHexString(),
    filename: 'existing-unrelated.png',
    contentType: 'image/png',
    buffer: VALID_PNG,
  });

  // Create tx failure via failing store transaction
  const failingTxStore = {
    database: () => rollbackStore.database(),
    transaction: async () => { throw new Error('Simulated tx failure'); },
  };
  await assert.rejects(
    restoreMongoBackup(backup, { dryRun: false, confirmation: 'RESTORE_MONGODB_BACKUP' }, failingTxStore),
    /MongoDB operation failed/i
  );
  // Pre-existing file remains intact; newly uploaded file was rolled back!
  const remainingFiles = await listGridFSFiles(rollbackStore.database());
  assert.equal(remainingFiles.length, 1);
  assert.equal(remainingFiles[0].fileId, preExisting.fileId);

  // Corrupted expense audit snapshot aborts orphan inspection safely without deleting anything
  const orphanMongo = new MockMongo();
  const orphanStore = orphanMongo.store();
  const oldDate = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await orphanMongo.collection(`${PRISHA_GRIDFS_BUCKET_NAME}.files`).insertOne({
    _id: 'old-orphan-1',
    filename: 'old-orphan.pdf',
    length: 10,
    uploadDate: oldDate,
    contentType: 'application/pdf',
    metadata: { mimeType: 'application/pdf' },
  });
  await orphanMongo.collection('expense_audit_logs').insertOne({
    _id: 'bad-audit',
    expense_id: 'exp-1',
    previous_json: '{corrupt-json',
    new_json: '{}',
    reason: 'edit',
    changed_by_admin_id: 'admin-1',
    created_at: oldDate,
  });
  await assert.rejects(
    inspectMongoOrphanGridFSFiles(orphanStore, { minAgeMs: 0 }),
    /expense audit snapshot/i
  );

  // Without corruption: aged orphan IS detected and confirmed cleanup deletes only it and preserves recent uploads
  await orphanMongo.collection('expense_audit_logs').deleteMany({});
  await uploadValidatedFileToGridFS({
    buffer: VALID_PNG,
    originalName: 'fresh-concurrent.png',
    mimeType: 'image/png',
    entityType: 'EXPENSE_RECEIPT',
  }, orphanStore);
  const inspected = await inspectMongoOrphanGridFSFiles(orphanStore);
  assert.equal(inspected.orphans.length, 1);
  assert.equal(inspected.protectedRecent.length, 1);
  assert.equal(inspected.orphans[0].filename, 'old-orphan.pdf');

  await assert.rejects(
    cleanupMongoOrphanGridFSFiles(orphanStore, { dryRun: false, confirmation: 'WRONG' }),
    /confirmation/i
  );
  const cleaned = await cleanupMongoOrphanGridFSFiles(orphanStore, {
    dryRun: false,
    confirmation: ORPHAN_CLEANUP_CONFIRMATION,
  });
  assert.equal(cleaned.deletedCount, 1);
  assert.deepEqual(cleaned.deletedFilenames, ['old-orphan.pdf']);
  assert.equal(cleaned.protectedRecentCount, 1);
  assert.equal((await listGridFSFiles(orphanStore.database())).length, 1);
});

test('Phase 7 deployment index validation covers both business collections and GridFS bucket indexes', async () => {
  assert.equal(GRIDFS_INDEX_PLANS.length, 2);
  assert.equal(GRIDFS_INDEX_PLANS[0].collection, `${PRISHA_GRIDFS_BUCKET_NAME}.files`);
  assert.equal(GRIDFS_INDEX_PLANS[1].collection, `${PRISHA_GRIDFS_BUCKET_NAME}.chunks`);
  assert.equal(GRIDFS_INDEX_PLANS[1].indexes[0].unique, true);

  const presentCollections = new Set<string>([
    ...INDEX_PLANS.map(p => p.collection),
    `${PRISHA_GRIDFS_BUCKET_NAME}.files`,
    `${PRISHA_GRIDFS_BUCKET_NAME}.chunks`,
  ]);
  const indexMap = new Map<string, Document[]>();
  for (const plan of INDEX_PLANS) {
    indexMap.set(plan.collection, plan.indexes.map(idx => ({ ...idx, name: idx.name })));
  }
  // Deliberately omit GridFS chunks index to verify validateMongoDeployment flags it
  indexMap.set(`${PRISHA_GRIDFS_BUCKET_NAME}.files`, [{ name: 'filename_1_uploadDate_1', key: { filename: 1, uploadDate: 1 } }]);
  indexMap.set(`${PRISHA_GRIDFS_BUCKET_NAME}.chunks`, []);

  const mockDb = {
    command: async () => ({ ok: 1 }),
    admin: () => ({
      command: async (cmd: Document) => ('buildInfo' in cmd ? { version: '7.0.0' } : { setName: 'rs0' }),
    }),
    listCollections: () => ({
      toArray: async () => [...presentCollections].map(name => ({ name })),
    }),
    collection: (name: string) => ({
      estimatedDocumentCount: async () => 0,
      listIndexes: () => ({ toArray: async () => indexMap.get(name) ?? [] }),
      aggregate: () => ({ toArray: async () => [] }),
      createIndexes: async (descs: Document[]) => {
        const list = indexMap.get(name) ?? [];
        list.push(...descs);
        indexMap.set(name, list);
        return descs.map(d => d.name);
      },
    }),
  } as unknown as Db;

  const mockClient = {} as MongoClient;
  const beforeApply = await validateMongoDeployment(mockClient, mockDb, {});
  assert.ok(beforeApply.missingIndexes.some(m => m.collection === `${PRISHA_GRIDFS_BUCKET_NAME}.chunks`));
  assert.equal(beforeApply.missingIndexes.some(m => m.collection === `${PRISHA_GRIDFS_BUCKET_NAME}.files`), false);

  await initializeMongoGridFS(mockDb as unknown as MongoDatabaseHandle);
  const afterGridInit = await validateMongoDeployment(mockClient, mockDb, {});
  assert.equal(afterGridInit.missingIndexes.some(m => m.collection.startsWith(PRISHA_GRIDFS_BUCKET_NAME)), false);
});

const isolatedPhase7Test = resolveIsolatedTestEnvironment();
test('Phase 7 real MongoDB + native GridFSBucket integration test (runs only when MONGODB_TEST_URI is set)', { skip: !isolatedPhase7Test.enabled ? isolatedPhase7Test.reason : false }, async () => {
  await ensureSrvDnsServers(isolatedPhase7Test.uri!);
  const client = new MongoClient(isolatedPhase7Test.uri!);
  const tempDbName = isolatedPhase7Test.databaseName!;
  const owned = isolatedPhase7Test.ownedDatabaseNames!;
  try {
    await client.connect();
    await cleanupOwnedTestDatabase(client, tempDbName, owned);
    const db = client.db(tempDbName);
    await initializeMongoGridFS(db);
    const stored = await uploadBufferToGridFS(db, {
      filename: `it-${Date.now()}.pdf`,
      contentType: 'application/pdf',
      buffer: VALID_PDF,
      metadata: { source: 'phase7-integration' },
    });
    const readBack = await readGridFSBuffer(db, stored.fileId);
    assert.deepEqual(readBack, VALID_PDF);
  } finally {
    assertSafeTestDatabaseOwnership(tempDbName, owned);
    await cleanupOwnedTestDatabase(client, tempDbName, owned).catch(() => {});
    await client.close();
  }
});
