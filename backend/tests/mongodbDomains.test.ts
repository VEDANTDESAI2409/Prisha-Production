import assert from 'node:assert/strict';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import { ObjectId, type ClientSession, type Collection, type Document } from 'mongodb';
import type { MongoDatabaseHandle } from '../src/db/mongo/connection';
import { MongoDomainError, type MongoDomainStore, nextMongoSequentialCode } from '../src/db/mongo/domains/common';
import { listMongoActivity } from '../src/db/mongo/domains/activity';
import { createKarigarAssignments, getKarigarAssignment, updateKarigarAssignment } from '../src/db/mongo/domains/assignments';
import { bulkMarkAttendance, computeAttendanceEarnedPaise } from '../src/db/mongo/domains/attendance';
import { createAdminSession, createInitialAdmin, isAdminSetupRequired, listAdminSessions, revokeAdminSession, validateAdminSession, verifyAdminCredentials, verifyAdminRecoveryKey } from '../src/db/mongo/domains/authentication';
import { createCalendarEvent, deleteCalendarEvent, listCalendarEvents, updateCalendarEvent } from '../src/db/mongo/domains/calendar';
import { createCustomer, getCustomer, listCustomers, setCustomerActive, updateCustomer } from '../src/db/mongo/domains/customers';
import { createEquipment, createEquipmentCategory, listEquipment, recordEquipmentMovement, updateEquipment, updateEquipmentCategory } from '../src/db/mongo/domains/equipment';
import { createKarigar, listKarigars, setKarigarActive, updateKarigar } from '../src/db/mongo/domains/karigars';
import { createMaterial, getMaterial, listMaterials, recordMaterialMovement, updateMaterial, type MaterialMovementInput } from '../src/db/mongo/domains/materials';
import { changeOrderStatus, createOrder, createOrderAttachment, deleteOrderAttachment, getOrder, listOrders } from '../src/db/mongo/domains/orders';
import { getBusinessSettings, updateBusinessSettings } from '../src/db/mongo/domains/settings';
import { createWorkTask, getWorkTask, updateWorkTask } from '../src/db/mongo/domains/tasks';
import { ensureScheduleLockDocuments, normalizeScheduleInterval, scheduleIntervalsOverlap } from '../src/db/mongo/domains/schedule';

type FilterRecord = Record<string, unknown>;
type UpdateRecord = Record<string, unknown>;

function compareValues(left: unknown, right: unknown): number | null {
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  if (typeof left === 'string' && typeof right === 'string') return left.localeCompare(right);
  return null;
}

function evaluate(expression: unknown, document: Document): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) return document[expression.slice(1)];
  if (Array.isArray(expression)) return expression.map(value => evaluate(value, document));
  if (!expression || typeof expression !== 'object' || expression instanceof Date || expression instanceof RegExp) return expression;
  const entries = Object.entries(expression);
  if (entries.length === 1) {
    const [operator, value] = entries[0];
    if (operator === '$ifNull' && Array.isArray(value)) return evaluate(value[0], document) ?? evaluate(value[1], document);
    if (operator === '$first') { const result = evaluate(value, document); return Array.isArray(result) ? result[0] : result; }
    if (operator === '$sum') return evaluate(value, document);
    if (operator === '$cond' && Array.isArray(value)) return Boolean(evaluate(value[0], document)) ? evaluate(value[1], document) : evaluate(value[2], document);
    if (operator === '$eq' && Array.isArray(value)) return evaluate(value[0], document) === evaluate(value[1], document);
    if (operator === '$ne' && Array.isArray(value)) return evaluate(value[0], document) !== evaluate(value[1], document);
    if (operator === '$in' && Array.isArray(value)) { const candidate = evaluate(value[0], document); const options = evaluate(value[1], document); return Array.isArray(options) && options.includes(candidate); }
    if (operator === '$and' && Array.isArray(value)) return value.every(part => Boolean(evaluate(part, document)));
    if (operator === '$not' && Array.isArray(value)) return !Boolean(evaluate(value[0], document));
    if (operator === '$lte' && Array.isArray(value)) return Number(evaluate(value[0], document)) <= Number(evaluate(value[1], document));
    if (operator === '$lt' && Array.isArray(value)) return Number(evaluate(value[0], document)) < Number(evaluate(value[1], document));
    if (operator === '$gte' && Array.isArray(value)) return Number(evaluate(value[0], document)) >= Number(evaluate(value[1], document));
    if (operator === '$gt' && Array.isArray(value)) return Number(evaluate(value[0], document)) > Number(evaluate(value[1], document));
    if (operator === '$multiply' && Array.isArray(value)) return value.map(part => Number(evaluate(part, document))).reduce((a, b) => a * b, 1);
    if (operator === '$subtract' && Array.isArray(value)) return Number(evaluate(value[0], document)) - Number(evaluate(value[1], document));
    if (operator === '$substrBytes' && Array.isArray(value)) return String(evaluate(value[0], document)).slice(Number(value[1]), Number(value[1]) + Number(value[2]));
  }
  const result: Document = {};
  for (const [key, value] of entries) result[key] = evaluate(value, document);
  return result;
}

function matches(document: Document, filter: FilterRecord): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$or') {
      if (!Array.isArray(expected) || !expected.some(item => matches(document, item as FilterRecord))) return false;
      continue;
    }
    if (key === '$expr') {
      if (!evaluate(expected, document)) return false;
      continue;
    }
    const actual = document[key];
    if (expected instanceof RegExp) {
      if (typeof actual !== 'string' || !expected.test(actual)) return false;
      continue;
    }
    if (expected && typeof expected === 'object' && !(expected instanceof Date) && !Array.isArray(expected)) {
      const operators = expected as Record<string, unknown>;
      for (const [operator, operand] of Object.entries(operators)) {
        if (operator === '$ne' && actual === operand) return false;
        if (operator === '$eq' && actual !== operand) return false;
        const comparison = compareValues(actual, operand);
        if (operator === '$gt' && (comparison === null || comparison <= 0)) return false;
        if (operator === '$gte' && (comparison === null || comparison < 0)) return false;
        if (operator === '$lt' && (comparison === null || comparison >= 0)) return false;
        if (operator === '$lte' && (comparison === null || comparison > 0)) return false;
        if (operator === '$in' && Array.isArray(operand) && !operand.includes(actual)) return false;
        if (operator === '$nin' && Array.isArray(operand) && operand.includes(actual)) return false;
        if (operator === '$regex') {
          const regex = new RegExp(String(operand), String(operators.$options ?? ''));
          if (typeof actual !== 'string' || !regex.test(actual)) return false;
        }
      }
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

class MemoryCollection {
  constructor(private rows: Document[] = []) {}

  find(filter: FilterRecord = {}) {
    let rows = this.rows.filter(row => matches(row, filter)).map(row => structuredClone(row));
    let offset = 0;
    let count = Number.POSITIVE_INFINITY;
    const cursor = {
      sort: (spec: Record<string, 1 | -1>) => {
        const entries = Object.entries(spec);
        rows.sort((left, right) => {
          for (const [key, direction] of entries) {
            const a = left[key]; const b = right[key];
            if (a === b) continue;
            return ((a as string | number) < (b as string | number) ? -1 : 1) * direction;
          }
          return 0;
        });
        return thisCursor;
      },
      project: (spec: Record<string, unknown>) => {
        rows = rows.map(row => {
          const projected: Document = {};
          for (const [key, expression] of Object.entries(spec)) {
            if (expression === 1) { if (key in row) projected[key] = row[key]; }
            else if (expression !== 0) projected[key] = evaluate(expression, row);
          }
          if (spec._id !== 0 && !('_id' in spec) && '_id' in row) projected._id = row._id;
          return projected;
        });
        return thisCursor;
      },
      skip: (value: number) => { offset = value; return thisCursor; },
      limit: (value: number) => { count = value; return thisCursor; },
      toArray: async () => rows.slice(offset, offset + count),
    };
    const thisCursor = cursor;
    return cursor;
  }

  async findOne(filter: FilterRecord = {}) {
    const row = this.rows.find(candidate => matches(candidate, filter));
    return row ? structuredClone(row) : null;
  }

  async countDocuments(filter: FilterRecord = {}) { return this.rows.filter(row => matches(row, filter)).length; }

  estimatedDocumentCount() { return Promise.resolve(this.rows.length); }

  aggregate(pipeline: Array<Record<string, unknown>> = []) {
    let rows = this.rows.map(row => structuredClone(row));
    for (const stage of pipeline) {
      if ('$match' in stage) rows = rows.filter(row => matches(row, stage.$match as FilterRecord));
      else if ('$project' in stage) {
        const spec = stage.$project as Record<string, unknown>;
        rows = rows.map(row => {
          const output: Document = {};
          for (const [key, expression] of Object.entries(spec)) {
            if (expression === 1) { if (key in row) output[key] = row[key]; }
            else if (expression !== 0) output[key] = evaluate(expression, row);
          }
          if (spec._id !== 0 && !('_id' in spec) && '_id' in row) output._id = row._id;
          return output;
        });
      } else if ('$set' in stage) {
        const spec = stage.$set as Record<string, unknown>;
        rows = rows.map(row => ({ ...row, ...Object.fromEntries(Object.entries(spec).map(([key, expression]) => [key, evaluate(expression, row)])) }));
      } else if ('$group' in stage) {
        const spec = stage.$group as Record<string, unknown>;
        const grouped = new Map<string, Document>();
        for (const row of rows) {
          const id = evaluate(spec._id, row);
          const key = JSON.stringify(id);
          let accumulator = grouped.get(key);
          if (!accumulator) { accumulator = { _id: id }; grouped.set(key, accumulator); }
          for (const [field, expression] of Object.entries(spec)) {
            if (field === '_id' || !expression || typeof expression !== 'object' || !('$sum' in expression)) continue;
            accumulator[field] = Number(accumulator[field] ?? 0) + Number(evaluate((expression as Record<string, unknown>).$sum, row) ?? 0);
          }
        }
        rows = [...grouped.values()];
      } else if ('$sort' in stage) {
        const spec = stage.$sort as Record<string, 1 | -1>; const entries = Object.entries(spec);
        rows.sort((left, right) => { for (const [field, direction] of entries) { const a = left[field]; const b = right[field]; if (a === b) continue; return ((a as string | number) < (b as string | number) ? -1 : 1) * direction; } return 0; });
      } else if ('$limit' in stage) rows = rows.slice(0, Number(stage.$limit));
      else if ('$lookup' in stage) {
        const lookup = stage.$lookup as { as: string };
        rows = rows.map(row => ({ ...row, [lookup.as]: [] }));
      }
    }
    return { toArray: async () => structuredClone(rows) };
  }

  private ensureUnique(document: Document, exceptId?: unknown) {
    const uniqueKeys: Record<string, string[]> = {
      admins: ['username', 'email'], admin_sessions: ['token_hash'], customers: ['customer_code'],
      karigars: ['karigar_code'], orders: ['order_code'], materials: ['material_code'], equipment: ['equipment_code'],
      equipment_categories: ['name'], expenses: ['expense_code'], customer_payments: ['payment_code'], karigar_payments: ['payout_code'],
      notification_outbox: ['delivery_id'], scheduled_reminders: ['reminder_key'], fcm_device_tokens: ['token'], notifications: ['dedupe_key'],
    };
    for (const key of ['_id', ...(uniqueKeys[this.name] ?? [])]) {
      const value = document[key];
      if (value === null || value === undefined) continue;
      if (this.rows.some(row => row._id !== exceptId && row[key] === value)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
    }
    if (this.name === 'customers' && document.is_active === 1 && this.rows.some(row => row._id !== exceptId && row.is_active === 1 && row.primary_mobile === document.primary_mobile)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
    if (this.name === 'karigars' && document.is_active === 1 && this.rows.some(row => row._id !== exceptId && row.is_active === 1 && row.mobile === document.mobile)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
    if (this.name === 'attendance' && this.rows.some(row => row._id !== exceptId && row.karigar_id === document.karigar_id && row.attendance_date === document.attendance_date)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
  }

  constructorName(name: string) { this.name = name; }
  private name = '';

  async insertOne(document: Document) {
    this.ensureUnique(document);
    this.rows.push(structuredClone(document));
    return { acknowledged: true, insertedId: document._id };
  }

  async insertMany(documents: Document[]) {
    for (const document of documents) await this.insertOne(document);
    return { acknowledged: true, insertedCount: documents.length };
  }

  async updateOne(filter: FilterRecord, update: UpdateRecord, options: { upsert?: boolean } = {}) {
    const row = this.rows.find(candidate => matches(candidate, filter));
    if (!row) {
      if (!options.upsert) return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      const base: Document = {};
      for (const [key, value] of Object.entries(filter)) if (!key.startsWith('$') && (value === null || typeof value !== 'object')) base[key] = value;
      this.applyUpdate(base, update, true);
      this.ensureUnique(base);
      this.rows.push(base);
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    const before = structuredClone(row);
    this.applyUpdate(row, update, false);
    this.ensureUnique(row, row._id);
    return { acknowledged: true, matchedCount: 1, modifiedCount: JSON.stringify(before) === JSON.stringify(row) ? 0 : 1, upsertedCount: 0 };
  }

  async updateMany(filter: FilterRecord, update: UpdateRecord) {
    const found = this.rows.filter(row => matches(row, filter));
    for (const row of found) this.applyUpdate(row, update, false);
    return { acknowledged: true, matchedCount: found.length, modifiedCount: found.length };
  }

  async replaceOne(filter: FilterRecord, replacement: Document, options: { upsert?: boolean } = {}) {
    const index = this.rows.findIndex(row => matches(row, filter));
    if (index < 0) {
      if (options.upsert) return this.insertOne(replacement).then(() => ({ acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1 }));
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
    }
    this.ensureUnique(replacement, this.rows[index]._id);
    this.rows[index] = structuredClone(replacement);
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }

  async deleteOne(filter: FilterRecord) {
    const index = this.rows.findIndex(row => matches(row, filter));
    if (index < 0) return { acknowledged: true, deletedCount: 0 };
    this.rows.splice(index, 1);
    return { acknowledged: true, deletedCount: 1 };
  }

  async deleteMany(filter: FilterRecord) {
    const before = this.rows.length;
    this.rows = this.rows.filter(row => !matches(row, filter));
    return { acknowledged: true, deletedCount: before - this.rows.length };
  }

  async findOneAndUpdate(filter: FilterRecord, update: UpdateRecord, options: { upsert?: boolean; returnDocument?: 'before' | 'after' } = {}) {
    let row = this.rows.find(candidate => matches(candidate, filter));
    if (!row && options.upsert) {
      const base: Document = {};
      for (const [key, value] of Object.entries(filter)) if (!key.startsWith('$') && (value === null || typeof value !== 'object')) base[key] = value;
      this.applyUpdate(base, update, true);
      this.ensureUnique(base);
      this.rows.push(base);
      return structuredClone(base);
    }
    if (!row) return null;
    const before = structuredClone(row);
    this.applyUpdate(row, update, false);
    return structuredClone(options.returnDocument === 'before' ? before : row);
  }

  async createIndexes() { return []; }

  private applyUpdate(document: Document, update: UpdateRecord, inserting: boolean) {
    if ('$set' in update) Object.assign(document, update.$set);
    if ('$inc' in update) for (const [key, increment] of Object.entries(update.$inc as Record<string, number>)) document[key] = Number(document[key] ?? 0) + increment;
    if (inserting && '$setOnInsert' in update) Object.assign(document, update.$setOnInsert);
  }
}

class MemoryMongo {
  private readonly collections = new Map<string, MemoryCollection>();
  private transactionQueue: Promise<void> = Promise.resolve();

  database(): MongoDatabaseHandle {
    return {
      command: async () => ({ ok: 1 }),
      collection: <T extends Document = Document>(name: string) => {
        let collection = this.collections.get(name);
        if (!collection) { collection = new MemoryCollection(); collection.constructorName(name); this.collections.set(name, collection); }
        return collection as unknown as Collection<T>;
      },
    };
  }

  store(): MongoDomainStore {
    return {
      database: () => this.database(),
      transaction: async <T>(operation: (session: ClientSession) => Promise<T>) => {
        let release: () => void = () => undefined;
        const next = new Promise<void>(resolve => { release = resolve; });
        const previous = this.transactionQueue;
        this.transactionQueue = previous.then(() => next);
        await previous;
        const snapshot = new Map([...this.collections].map(([name, collection]) => [name, structuredClone((collection as unknown as { rows: Document[] }).rows)]));
        try {
          return await operation({} as ClientSession);
        } catch (error) {
          this.collections.clear();
          for (const [name, rows] of snapshot) { const collection = new MemoryCollection(rows); collection.constructorName(name); this.collections.set(name, collection); }
          throw error;
        } finally {
          release();
        }
      },
    };
  }

  collection(name: string) { return this.database().collection<Document>(name); }
}

function customerInput(fullName: string, mobile: string) {
  return { fullName, primaryMobile: mobile, alternateMobile: null, email: '', address: null, city: null, notes: null };
}

function karigarInput(fullName = 'Crew Member', mobile = '9000000001') {
  return { fullName, mobile, address: null, skills: ['lighting'], workCategory: 'Lighting', joiningDate: '2024-01-01', paymentType: 'DAILY_WAGE', defaultRatePaise: 70000, notes: null };
}

function orderInput(customerId: string, title = 'Stage build') {
  return {
    customerId, orderType: 'SERVICE', orderSource: 'DIRECT', orderDate: '2026-11-21', dueDate: '2026-12-01',
    priority: 'MEDIUM', status: 'NEW', title, agreedTotalPaise: 120000, estimatedCostPaise: 50000,
    items: [{ itemName: 'Stage', quantity: 2, unitPricePaise: 60000 }],
  };
}

test('mock transactions roll back writes and sequential counters allocate unique ordered codes', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const codes = await Promise.all(Array.from({ length: 25 }, () => nextMongoSequentialCode(store, 'TEST', 'TST')));
  assert.equal(new Set(codes).size, 25);
  assert.ok(codes.includes('TST-0001'));
  assert.ok(codes.includes('TST-0025'));
  await assert.rejects(store.transaction(async () => {
    await memory.collection('customers').insertOne({ _id: new ObjectId(), full_name: 'Temporary' });
    throw new Error('transaction failure');
  }));
  assert.equal(await memory.collection('customers').countDocuments({}), 0);
});

test('Mongo auth verifies bcrypt credentials and recovery keys, stores only token hashes, and revokes sessions', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const now = '2026-11-21T08:00:00.000Z';
  const passwordHash = await bcrypt.hash('A-strong-password', 4);
  const recoveryHash = await bcrypt.hash('PRISHA-ABC123-DEF456-GHI789', 4);
  const profile = await createInitialAdmin({ name: 'Owner', username: 'Owner', email: 'OWNER@EXAMPLE.TEST', passwordHash, recoveryKeyHash: recoveryHash, now }, store);
  assert.equal(profile.username, 'owner');
  assert.equal('password_hash' in profile, false);
  assert.equal(await memory.collection('equipment_categories').countDocuments({}), 4);
  assert.deepEqual(await verifyAdminCredentials('OWNER', 'A-strong-password', store), profile);
  assert.equal(await verifyAdminCredentials('owner@example.test', 'wrong', store), null);
  assert.deepEqual(await verifyAdminRecoveryKey('owner', 'PRISHA-ABC123-DEF456-GHI789', store), { adminId: profile.id });
  assert.equal(await verifyAdminRecoveryKey('owner', 'wrong-recovery-key', store), null);
  assert.equal(await isAdminSetupRequired(store), false);
  await assert.rejects(createInitialAdmin({ name: 'Second', username: 'other', email: 'other@example.test', passwordHash, recoveryKeyHash: recoveryHash, now }, store), MongoDomainError);
  await createAdminSession({ adminId: profile.id, tokenHash: 'hmac-token-digest', expiresAt: '2026-11-22T08:00:00.000Z', now, userAgent: 'Agent', deviceLabel: 'Browser on Linux' }, store);
  const sessions = await listAdminSessions(profile.id, now, store);
  assert.equal(sessions.length, 1);
  assert.equal((await validateAdminSession('hmac-token-digest', now, store))?.admin.id, profile.id);
  assert.equal('token_hash' in sessions[0], false);
  const storedSession = await memory.collection('admin_sessions').findOne({ token_hash: 'hmac-token-digest' });
  assert.ok(storedSession);
  assert.equal('raw_token' in storedSession, false);
  await revokeAdminSession(profile.id, sessions[0].id, now, store);
  assert.equal(await validateAdminSession('hmac-token-digest', now, store), null);
});

test('business settings preserve defaults and update existing keys and types', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const defaults = await getBusinessSettings(store);
  assert.equal(defaults.businessName, 'Prisha Production');
  assert.equal(defaults.defaultDailyWagePaise, 70000);
  const updated = await updateBusinessSettings({
    businessName: 'Prisha Test', tagline: 'Test business', timezone: 'Asia/Kolkata', currencyCode: 'INR',
    defaultDailyWagePaise: 80000, halfDayMultiplierBps: 5000,
    orderCategories: ['Service'], productCategories: ['Props'], serviceCategories: ['Setup'],
    materialCategories: ['General'], expenseCategories: ['Other'], paymentMethods: ['Cash'], units: ['pcs'],
    notificationPrefs: { reminderTwoDaysBefore: true, reminderOnDeadlineDay: true, overdueOrderAlerts: true, lowStockAlerts: true, pendingSalaryAlerts: true, pendingCustomerPaymentAlerts: true, upcomingEventAlerts: true },
  }, 'admin-1', store);
  assert.equal(updated.settings.businessName, 'Prisha Test');
  assert.equal((await getBusinessSettings(store)).defaultDailyWagePaise, 80000);
});

test('customer CRUD enforces active mobile uniqueness, search pagination, and order history calculations', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const first = await createCustomer(customerInput('Asha Rao', '90000 11111'), 'admin', store);
  const second = await createCustomer(customerInput('Bina Shah', '9000022222'), 'admin', store);
  assert.equal(first.customer.customer_code, 'CUST-0001');
  await assert.rejects(createCustomer(customerInput('Duplicate', '9000011111'), 'admin', store), error => error instanceof MongoDomainError && error.statusCode === 409);
  const page = await listCustomers({ status: 'active', search: 'asha', page: 1, limit: 1 }, store);
  assert.equal(page.customers.length, 1);
  assert.equal(page.pagination.total, 1);
  await updateCustomer(first.customer.id, customerInput('Asha Rao Updated', '9000011111'), 'admin', store);
  assert.equal((await getCustomer(first.customer.id, store)).customer.full_name, 'Asha Rao Updated');
  const order = await createOrder(orderInput(first.customer.id), 'admin', undefined, store);
  assert.equal(order.order.order_code.startsWith('ORD-'), true);
  const detail = await getCustomer(first.customer.id, store);
  assert.equal(detail.stats.totalOrders, 1);
  assert.equal(detail.stats.totalBilledPaise, 120000);
  await setCustomerActive(first.customer.id, false, 'admin', store);
  const third = await createCustomer(customerInput('New Owner', '9000011111'), 'admin', store);
  assert.equal(third.customer.primary_mobile, '9000011111');
  await assert.rejects(setCustomerActive(first.customer.id, true, 'admin', store), MongoDomainError);
  assert.equal(second.customer.is_active, 1);
});

test('order creation, items, status history and attachment metadata remain transactional', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const customer = await createCustomer(customerInput('Customer', '9000033333'), 'admin', store);
  const created = await createOrder(orderInput(customer.customer.id), 'admin', undefined, store);
  assert.equal(created.items[0].line_total_paise, 120000);
  const detail = await getOrder(created.order.id, store);
  assert.equal(detail.items.length, 1);
  assert.equal(detail.statusHistory[0].to_status, 'NEW');
  await changeOrderStatus(created.order.id, { status: 'CANCELLED' }, 'admin', undefined, store).then(() => assert.fail('reason should be required'), error => assert.ok(error instanceof MongoDomainError));
  await changeOrderStatus(created.order.id, { status: 'CONFIRMED' }, 'admin', undefined, store);
  assert.equal((await getOrder(created.order.id, store)).statusHistory.length, 2);
  const attachment = await createOrderAttachment(created.order.id, { fileName: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: 12, storagePath: 'stored-file-name' }, 'admin', store);
  const deleted = await deleteOrderAttachment(created.order.id, attachment.attachment.id, 'admin', store);
  assert.equal(deleted.physicalFileChanged, false);
  const before = await memory.collection('orders').countDocuments({});
  await assert.rejects(createOrder(orderInput('missing-customer'), 'admin', undefined, store), MongoDomainError);
  assert.equal(await memory.collection('orders').countDocuments({}), before);
  const listed = await listOrders({ customerId: customer.customer.id, page: 1, limit: 1 }, store);
  assert.equal(listed.pagination.total, 1);
});

test('karigars preserve wage fields; assignments and tasks validate references and schedules', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const customer = await createCustomer(customerInput('Customer', '9000044444'), 'admin', store);
  const order = await createOrder(orderInput(customer.customer.id), 'admin', undefined, store);
  const karigar = await createKarigar(karigarInput(), 'admin', store);
  assert.equal(karigar.karigar.default_rate_paise, 70000);
  await updateKarigar(karigar.karigar.id, { ...karigarInput('Crew Updated'), mobile: '9000000001', defaultRatePaise: 72000 }, 'admin', store);
  assert.equal((await listKarigars({ search: 'updated' }, store)).karigars[0].default_rate_paise, 72000);
  await assert.rejects(createKarigarAssignments({ orderId: 'missing', karigarId: karigar.karigar.id, assignedDate: '2030-02-01', workDescription: 'Build rig', paymentType: 'DAILY_WAGE', agreedRatePaise: 70000 }, 'admin', undefined, store), MongoDomainError);
  const created = await createKarigarAssignments({ orderId: order.order.id, karigarId: karigar.karigar.id, assignedDate: '2030-02-01', expectedCompletionDate: '2030-02-02', workDescription: 'Build rig', paymentType: 'DAILY_WAGE', agreedRatePaise: 70000 }, 'admin', undefined, store);
  const assignment = await getKarigarAssignment(created.assignmentIds[0], store);
  assert.equal(assignment.assignment.work_status, 'ASSIGNED');
  await updateKarigarAssignment(created.assignmentIds[0], { workStatus: 'IN_PROGRESS', notes: 'Started' }, 'admin', undefined, store);
  assert.equal((await getKarigarAssignment(created.assignmentIds[0], store)).assignment.work_status, 'IN_PROGRESS');
  await assert.rejects(createWorkTask({ orderId: order.order.id, karigarId: karigar.karigar.id, assignmentId: created.assignmentIds[0], title: 'Build task', startDate: '2030-02-01', expectedCompletionDate: '2030-02-02' }, 'admin', undefined, store), error => error instanceof MongoDomainError && error.statusCode === 409);
  const task = await createWorkTask({ orderId: order.order.id, title: 'Prepare invoice', startDate: '2030-02-10', expectedCompletionDate: '2030-02-11', initialNote: 'Started' }, 'admin', undefined, store);
  assert.equal((await getWorkTask(task.task.id, store)).task.dailyNotes.length, 1);
  await updateWorkTask(task.task.id, { progressPercent: 100 }, 'admin', undefined, store);
  assert.equal((await getWorkTask(task.task.id, store)).task.status, 'COMPLETED');
  await assert.rejects(updateWorkTask(task.task.id, { status: 'IN_PROGRESS' }, 'admin', undefined, store), error => error instanceof MongoDomainError && error.statusCode === 409);
  await setKarigarActive(karigar.karigar.id, false, 'admin', store);
  assert.equal((await listKarigars({ status: 'inactive' }, store)).karigars.length, 1);
});

test('attendance uses the preserved wage calculation and unique karigar/date rule', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const karigar = await createKarigar(karigarInput(), 'admin', store);
  assert.equal(computeAttendanceEarnedPaise('HALF_DAY', 70000, 5000), 35000);
  assert.equal(computeAttendanceEarnedPaise('ABSENT', 70000, 5000), 0);
  const input = { attendanceDate: '2026-11-21', records: [{ karigarId: karigar.karigar.id, status: 'PRESENT' }] };
  assert.deepEqual(await bulkMarkAttendance(input, 'admin', undefined, store), { insertedCount: 1, updatedCount: 0 });
  await assert.rejects(bulkMarkAttendance(input, 'admin', undefined, store), error => error instanceof MongoDomainError && error.statusCode === 409);
  assert.deepEqual(await bulkMarkAttendance({ ...input, allowUpdate: true, records: [{ karigarId: karigar.karigar.id, status: 'HALF_DAY' }] }, 'admin', undefined, store), { insertedCount: 0, updatedCount: 1 });
  const row = await memory.collection('attendance').findOne({ karigar_id: karigar.karigar.id });
  assert.equal(row?.earned_paise, 35000);
});

test('material movement rules keep stock nonnegative and movement records atomic', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const material = await createMaterial({ name: 'Cable', category: 'Electrical', unit: 'meter', availableQty: 5, minStockLevel: 1, costPerUnitPaise: 25 }, { id: 'admin', name: 'Admin' }, store);
  assert.equal((await listMaterials({ lowStockOnly: true }, store)).materials.length, 0);
  const movement: MaterialMovementInput = { materialId: material.material.id, movementType: 'ISSUED', quantity: 3, movementDate: '2026-11-21', personName: 'Crew' };
  const issued = await recordMaterialMovement(movement, store);
  assert.match(issued.movementId, /^[0-9a-f-]{36}$/i);
  assert.equal(issued.availableQty, 2);
  assert.equal(issued.issuedQty, 3);
  await assert.rejects(recordMaterialMovement({ ...movement, quantity: 4 }, store), MongoDomainError);
  assert.equal(await memory.collection('material_movements').countDocuments({}), 2);
  const returned = await recordMaterialMovement({ ...movement, movementType: 'RETURNED_UNUSED', quantity: 2 }, store);
  assert.equal(returned.availableQty, 4);
  await recordMaterialMovement({ ...movement, movementType: 'CONSUMED', sourcePool: 'AVAILABLE', quantity: 4 }, store);
  await assert.rejects(recordMaterialMovement({ ...movement, movementType: 'CONSUMED', sourcePool: 'AVAILABLE', quantity: 1 }, store), MongoDomainError);
  assert.equal((await getMaterial(material.material.id, store)).movements.length, 4);
  await updateMaterial(material.material.id, { name: 'Cable Updated', category: 'Electrical', unit: 'meter', minStockLevel: 0, costPerUnitPaise: 30 }, store);
  assert.equal((await getMaterial(material.material.id, store)).material.name, 'Cable Updated');
});

test('equipment categories, CRUD reads and atomic movements preserve inventory counters', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const category = await createEquipmentCategory({ name: 'Sound', trackingMode: 'QUANTITY' }, store);
  const equipment = await createEquipment({ name: 'Speaker', categoryId: category.category.id, trackingMode: 'QUANTITY', totalQty: 3 }, 'admin', store);
  assert.equal((await listEquipment({}, store)).equipment[0].category_name, 'Sound');
  await updateEquipmentCategory(category.category.id, { name: 'Sound Gear', trackingMode: 'QUANTITY' }, store);
  await updateEquipment(equipment.equipment.id, { name: 'Speaker Updated' }, store);
  await recordEquipmentMovement({ equipmentId: equipment.equipment.id, movementType: 'ISSUE', quantity: 2, personName: 'Crew', movementDate: '2026-11-21' }, store);
  await assert.rejects(recordEquipmentMovement({ equipmentId: equipment.equipment.id, movementType: 'ISSUE', quantity: 2, personName: 'Crew', movementDate: '2026-11-21' }, store), MongoDomainError);
  const returned = await recordEquipmentMovement({ equipmentId: equipment.equipment.id, movementType: 'RETURN', quantity: 1, conditionOnReturn: 'DAMAGED', personName: 'Crew', movementDate: '2026-11-21' }, store);
  assert.equal(returned.damagedQty, 1);
  assert.equal((await listEquipment({ maintenanceStatus: 'NEEDS_MAINTENANCE' }, store)).equipment.length, 1);
});

test('calendar conflict checks cover overlaps and honor explicit allowConflict', async () => {
  const first = normalizeScheduleInterval('2031-03-01T10:00', '2031-03-01T12:00');
  const overlap = normalizeScheduleInterval('2031-03-01T11:00', '2031-03-01T13:00');
  assert.ok(first && overlap && scheduleIntervalsOverlap(first, overlap));
  const memory = new MemoryMongo();
  const store = memory.store();
  const karigar = await createKarigar(karigarInput(), 'admin', store);
  const base = { title: 'Site visit', eventType: 'SITE_VISIT', startDatetime: '2031-03-01T10:00', endDatetime: '2031-03-01T12:00', karigarId: karigar.karigar.id };
  const created = await createCalendarEvent(base, 'admin', store);
  assert.equal(created.conflictWarning, null);
  await updateCalendarEvent(created.event.id, { ...base, title: 'Updated site visit' }, store);
  assert.equal((await listCalendarEvents({ start: '2031-03-01', end: '2031-03-01' }, store)).events[0].title, 'Updated site visit');
  await assert.rejects(createCalendarEvent({ ...base, title: 'Second', startDatetime: '2031-03-01T11:00', endDatetime: '2031-03-01T13:00' }, 'admin', store), error => error instanceof MongoDomainError && error.statusCode === 409);
  const allowed = await createCalendarEvent({ ...base, title: 'Allowed', startDatetime: '2031-03-01T11:00', endDatetime: '2031-03-01T13:00', allowConflict: true }, 'admin', store);
  assert.ok(allowed.conflictWarning);
  assert.equal((await listCalendarEvents({ start: '2031-03-01', end: '2031-03-01' }, store)).events.length, 2);
  await deleteCalendarEvent(created.event.id, store);
  assert.equal((await listCalendarEvents({ start: '2031-03-01', end: '2031-03-01' }, store)).events.length, 1);

  const concurrentMemory = new MemoryMongo();
  const concurrentStore = concurrentMemory.store();
  const concurrentKarigar = await createKarigar(karigarInput('Concurrent Crew', '9000000099'), 'admin', concurrentStore);
  const concurrentEvent = { ...base, karigarId: concurrentKarigar.karigar.id };
  const outcomes = await Promise.allSettled([
    createCalendarEvent({ ...concurrentEvent, title: 'Concurrent A' }, 'admin', concurrentStore),
    createCalendarEvent({ ...concurrentEvent, title: 'Concurrent B' }, 'admin', concurrentStore),
  ]);
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  assert.equal(await concurrentMemory.collection('calendar_events').countDocuments({}), 1);
});

test('activity logs are filterable and do not expose credential fields', async () => {
  const memory = new MemoryMongo();
  const store = memory.store();
  const hash = await bcrypt.hash('A-strong-password', 4);
  const profile = await createInitialAdmin({ name: 'Owner', username: 'owner', email: 'owner@example.test', passwordHash: hash, recoveryKeyHash: hash, now: new Date().toISOString() }, store);
  const logs = await listMongoActivity({ entityType: 'ADMIN', entityId: profile.id }, store);
  assert.equal(logs.activityLogs.length, 1);
  assert.equal('password_hash' in logs.activityLogs[0], false);
});
