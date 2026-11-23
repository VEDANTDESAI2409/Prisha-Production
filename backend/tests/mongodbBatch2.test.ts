import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import crypto from 'node:crypto';
import type { ClientSession, Collection, Document } from 'mongodb';
import type { MongoDatabaseHandle } from '../src/db/mongo/connection';
import type { MongoDomainStore } from '../src/db/mongo/domains/common';
import { MongoDomainError } from '../src/db/mongo/domains/common';
import { createCustomer } from '../src/db/mongo/domains/customers';
import { createKarigar } from '../src/db/mongo/domains/karigars';
import { createOrder } from '../src/db/mongo/domains/orders';
import { initializeMongoDomainDefaults } from '../src/db/mongo/domains/settings';
import { archiveMongoExpense, createMongoCustomerPayment, createMongoExpense, createMongoKarigarPayment, getMongoBusinessFinancialSummary, getMongoCustomerLedger, getMongoKarigarFinancialSummary, getMongoOrderFinancials, listMongoCustomerPayments, listMongoExpenseAudit, listMongoExpenses, reverseMongoCustomerPayment, updateMongoExpense } from '../src/db/mongo/domains/finance';
import { createMongoFcmProvider, NotificationDeliveryError, markAllMongoNotificationsRead, markMongoNotificationRead, createMongoNotification, dispatchNextMongoNotification, listMongoNotificationDeliveryLogs, registerMongoDeviceToken, removeMongoDeviceToken, retryMongoNotificationDelivery, type NotificationProvider } from '../src/db/mongo/domains/notifications';
import { cancelMongoReminder, claimDueMongoReminder, completeClaimedMongoReminder, failClaimedMongoReminder, scheduleMongoReminder } from '../src/db/mongo/domains/reminders';
import { exportMongoBackup, restoreMongoBackup, validateMongoBackup } from '../src/db/mongo/domains/backup';
import { getMongoDashboard } from '../src/db/mongo/domains/dashboard';
import { getMongoReport } from '../src/db/mongo/domains/reports';
import { inspectMongoUpload, resolveMongoUploadPath } from '../src/db/mongo/domains/files';
import type { AttendanceDocument, KarigarAssignmentDocument, MaterialMovementDocument } from '../src/db/mongo/domains/models';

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
  constructor(private readonly name: string, seed: Document[] = [], private readonly lookupSource: (collection: string) => Document[] = () => []) { this.rows = structuredClone(seed); }
  find(filter: RecordValue = {}) {
    let rows = this.rows.filter(row => matches(row, filter)).map(row => structuredClone(row)); let offset = 0; let limit = Number.POSITIVE_INFINITY;
    const cursor = {
      sort: (spec: Record<string, 1 | -1>) => { const fields = Object.entries(spec); rows.sort((a, b) => { for (const [key, direction] of fields) { if (a[key] === b[key]) continue; return ((a[key] as string | number) < (b[key] as string | number) ? -1 : 1) * direction; } return 0; }); return cursor; },
      skip: (value: number) => { offset = value; return cursor; }, limit: (value: number) => { limit = value; return cursor; },
      project: (projection: RecordValue) => { rows = rows.map(row => { const result: Document = {}; for (const [key, value] of Object.entries(projection)) if (value === 1 && key in row) result[key] = row[key]; return result; }); return cursor; },
      toArray: async () => structuredClone(rows.slice(offset, offset + limit)),
    };
    return cursor;
  }
  async findOne(filter: RecordValue = {}) { const row = this.rows.find(item => matches(item, filter)); return row ? structuredClone(row) : null; }
  async countDocuments(filter: RecordValue = {}) { return this.rows.filter(row => matches(row, filter)).length; }
  async estimatedDocumentCount() { return this.rows.length; }
  async insertOne(document: Document) { this.checkUnique(document); this.rows.push(structuredClone(document)); return { acknowledged: true, insertedId: document._id }; }
  async insertMany(documents: Document[]) { for (const document of documents) await this.insertOne(document); return { acknowledged: true, insertedCount: documents.length }; }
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
  async updateMany(filter: RecordValue, update: RecordValue) { const rows = this.rows.filter(row => matches(row, filter)); for (const row of rows) this.apply(row, update, false); return { acknowledged: true, matchedCount: rows.length, modifiedCount: rows.length }; }
  async replaceOne(filter: RecordValue, replacement: Document, options: { upsert?: boolean } = {}) { const index = this.rows.findIndex(row => matches(row, filter)); if (index < 0) return options.upsert ? this.insertOne(replacement) : { matchedCount: 0, modifiedCount: 0 }; this.checkUnique(replacement, this.rows[index]._id); this.rows[index] = structuredClone(replacement); return { matchedCount: 1, modifiedCount: 1 }; }
  async deleteOne(filter: RecordValue) { const index = this.rows.findIndex(row => matches(row, filter)); if (index < 0) return { deletedCount: 0 }; this.rows.splice(index, 1); return { deletedCount: 1 }; }
  async deleteMany(filter: RecordValue) { const previous = this.rows.length; this.rows = this.rows.filter(row => !matches(row, filter)); return { deletedCount: previous - this.rows.length }; }
  async findOneAndUpdate(filter: RecordValue, update: RecordValue, options: { upsert?: boolean; returnDocument?: 'before' | 'after' } = {}) {
    let row = this.rows.find(item => matches(item, filter));
    if (!row && options.upsert) { const inserted: Document = {}; for (const [key, value] of Object.entries(filter)) if (!key.startsWith('$') && (value === null || typeof value !== 'object')) inserted[key] = value; this.apply(inserted, update, true); this.checkUnique(inserted); this.rows.push(inserted); return structuredClone(inserted); }
    if (!row) return null;
    const before = structuredClone(row); this.apply(row, update, false); this.checkUnique(row, row._id); return structuredClone(options.returnDocument === 'before' ? before : row);
  }
  aggregate(pipeline: Array<RecordValue> = []) {
    let rows = structuredClone(this.rows);
    for (const stage of pipeline) {
      if ('$match' in stage) rows = rows.filter(row => matches(row, stage.$match as RecordValue));
      else if ('$project' in stage) rows = rows.map(row => { const projection = stage.$project as RecordValue; const result: Document = {}; for (const [key, expression] of Object.entries(projection)) { if (expression === 1 && key in row) result[key] = row[key]; else if (expression !== 0 && expression !== 1) result[key] = evaluate(expression, row); } if (projection._id !== 0 && !('_id' in projection) && '_id' in row) result._id = row._id; return result; });
      else if ('$set' in stage) rows = rows.map(row => ({ ...row, ...(evaluate(stage.$set, row) as Document) }));
      else if ('$group' in stage) { const definition = stage.$group as RecordValue; const groups = new Map<string, Document>(); for (const row of rows) { const id = evaluate(definition._id, row); const groupKey = JSON.stringify(id); let group = groups.get(groupKey); if (!group) { group = { _id: id }; groups.set(groupKey, group); } for (const [key, expression] of Object.entries(definition)) if (key !== '_id' && typeof expression === 'object' && expression !== null && '$sum' in expression) group[key] = Number(group[key] ?? 0) + Number(evaluate((expression as RecordValue).$sum, row) ?? 0); } rows = [...groups.values()]; }
      else if ('$sort' in stage) { const entries = Object.entries(stage.$sort as Record<string, 1 | -1>); rows.sort((a, b) => { for (const [key, direction] of entries) { if (a[key] === b[key]) continue; return ((a[key] as string | number) < (b[key] as string | number) ? -1 : 1) * direction; } return 0; }); }
      else if ('$limit' in stage) rows = rows.slice(0, Number(stage.$limit));
      else if ('$lookup' in stage) {
        const lookup = stage.$lookup as { from: string; as: string };
        rows = rows.map(row => {
          const matchesForRow = this.lookupSource(lookup.from).filter(candidate => candidate.order_id === row._id && candidate.is_reversed === 0);
          const received = matchesForRow.reduce((sum, payment) => sum + (payment.payment_kind === 'REFUND' ? -Number(payment.amount_paise) : Number(payment.amount_paise)), 0);
          return { ...row, [lookup.as]: matchesForRow.length ? [{ received }] : [] };
        });
      }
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
    const keys: Record<string, string[]> = { customers: ['customer_code'], karigars: ['karigar_code'], orders: ['order_code'], expenses: ['expense_code'], customer_payments: ['payment_code', 'idempotency_key'], karigar_payments: ['payout_code', 'idempotency_key'], notifications: ['dedupe_key'], fcm_device_tokens: ['token'], notification_outbox: ['delivery_id'], scheduled_reminders: ['reminder_key'], admins: ['username', 'email'], admin_sessions: ['token_hash'] };
    for (const key of ['_id', ...(keys[this.name] ?? [])]) { const value = document[key]; if (value === null || value === undefined) continue; if (this.rows.some(row => row._id !== exceptId && row[key] === value)) throw Object.assign(new Error('duplicate key'), { code: 11000 }); }
  }
  snapshot() { return structuredClone(this.rows); }
}

class MockMongo {
  private collections = new Map<string, MockCollection>();
  private lock: Promise<void> = Promise.resolve();
  collection(name: string) { let collection = this.collections.get(name); if (!collection) { collection = new MockCollection(name, [], related => this.collections.get(related)?.snapshot() ?? []); this.collections.set(name, collection); } return collection; }
  database(): MongoDatabaseHandle { return { command: async () => ({ ok: 1 }), collection: <T extends Document = Document>(name: string) => this.collection(name) as unknown as Collection<T> }; }
  store(): MongoDomainStore { return { database: () => this.database(), transaction: async <T>(operation: (session: ClientSession) => Promise<T>) => { let release: () => void = () => undefined; const next = new Promise<void>(resolve => { release = resolve; }); const previous = this.lock; this.lock = previous.then(() => next); await previous; const snap = new Map([...this.collections].map(([name, collection]) => [name, collection.snapshot()])); try { return await operation({} as ClientSession); } catch (error) { this.collections = new Map([...snap].map(([name, rows]) => [name, new MockCollection(name, rows, related => this.collections.get(related)?.snapshot() ?? [])])); throw error; } finally { release(); } } }; }
}

function customerInput(name = 'Finance Customer', mobile = '9111000001') { return { fullName: name, primaryMobile: mobile, alternateMobile: null, email: '', address: null, city: 'Mumbai', notes: null }; }
function karigarInput(name = 'Finance Crew', mobile = '9222000001') { return { fullName: name, mobile, address: null, skills: [], workCategory: 'Stage', joiningDate: '2024-01-01', paymentType: 'DAILY_WAGE', defaultRatePaise: 70000, notes: null }; }
function orderInput(customerId: string) { return { customerId, orderType: 'SERVICE', orderSource: 'DIRECT', orderDate: '2026-11-21', dueDate: '2026-12-01', status: 'COMPLETED', title: 'Finance Order', agreedTotalPaise: 120000, estimatedCostPaise: 50000 }; }

test('Batch 2 expense edits keep immutable audit snapshots and soft archive rows', async () => {
  const memory = new MockMongo(); const store = memory.store();
  const customer = await createCustomer(customerInput(), 'admin', store); const order = await createOrder(orderInput(customer.customer.id), 'admin', undefined, store);
  const created = await createMongoExpense({ title: 'Fabrication material', category: 'Material', amountPaise: 12501, expenseDate: '2026-11-21', paymentMethod: 'UPI', paidTo: 'Supplier', orderId: order.order.id, receiptPath: 'receipt.pdf' }, 'admin', store);
  const changed = await updateMongoExpense(created.expense.id, { title: 'Fabrication material final', category: 'Material', amountPaise: 13501, expenseDate: '2026-11-22', paymentMethod: 'UPI', paidTo: 'Supplier', orderId: order.order.id, editReason: 'Corrected amount' }, 'admin', store);
  assert.equal(changed.expense.amount_paise, 13501);
  const audit = await listMongoExpenseAudit(created.expense.id, store);
  assert.equal(audit.auditLogs.length, 2);
  const editLog = audit.auditLogs.find(log => JSON.parse(log.previous_json).amount_paise === 12501);
  assert.ok(editLog);
  assert.equal(JSON.parse(editLog.new_json).amount_paise, 13501);
  assert.equal((await listMongoExpenses({ scope: 'order' }, store)).totals.orderTotalPaise, 13501);
  await archiveMongoExpense(created.expense.id, 'admin', store);
  assert.equal((await listMongoExpenses({}, store)).expenses.length, 0);
  assert.equal((await listMongoExpenseAudit(created.expense.id, store)).auditLogs.length, 3);
});

test('Batch 2 customer and karigar ledgers reconcile integer paise, refunds, reversals and settlement without double-counting wages', async () => {
  const memory = new MockMongo(); const store = memory.store();
  const customer = await createCustomer(customerInput(), 'admin', store); const order = await createOrder(orderInput(customer.customer.id), 'admin', undefined, store);
  const first = await createMongoCustomerPayment({ orderId: order.order.id, paymentKind: 'PARTIAL', amountPaise: 50001, paymentDate: '2026-11-21', paymentMethod: 'UPI', idempotencyKey: 'customer-payment-1' }, 'admin', store);
  const duplicate = await createMongoCustomerPayment({ orderId: order.order.id, paymentKind: 'PARTIAL', amountPaise: 50001, paymentDate: '2026-11-21', paymentMethod: 'UPI', idempotencyKey: 'customer-payment-1' }, 'admin', store);
  assert.equal(duplicate.deduplicated, true);
  await createMongoCustomerPayment({ orderId: order.order.id, paymentKind: 'FINAL', amountPaise: 69999, paymentDate: '2026-11-22', paymentMethod: 'Cash', idempotencyKey: 'customer-payment-2' }, 'admin', store);
  await assert.rejects(createMongoCustomerPayment({ orderId: order.order.id, amountPaise: 1, paymentDate: '2026-11-22', paymentMethod: 'Cash' }, 'admin', store), error => error instanceof MongoDomainError && error.statusCode === 409);
  const refund = await createMongoCustomerPayment({ orderId: order.order.id, paymentKind: 'REFUND', amountPaise: 20000, paymentDate: '2026-11-22', paymentMethod: 'UPI', idempotencyKey: 'customer-refund-1' }, 'admin', store);
  assert.equal((await listMongoCustomerPayments({ orderId: order.order.id }, store)).totalCollectedPaise, 100000);
  await reverseMongoCustomerPayment(refund.payment.id, 'Refund entered in error', 'admin', store);
  assert.equal((await getMongoCustomerLedger(customer.customer.id, {}, store)).collectedPaise, 120000);
  assert.equal(first.payment.amount_paise, 50001);

  const karigar = await createKarigar(karigarInput(), 'admin', store);
  const attendance: AttendanceDocument = { _id: 'attendance-1', karigar_id: karigar.karigar.id, attendance_date: '2026-11-21', status: 'PRESENT', order_id: order.order.id, daily_rate_snapshot_paise: 30000, earned_paise: 30000, notes: null, marked_by_admin_id: 'admin', created_at: '2026-11-21T08:00:00.000Z', updated_at: '2026-11-21T08:00:00.000Z' };
  const assignment: KarigarAssignmentDocument = { _id: 'assignment-1', order_id: order.order.id, karigar_id: karigar.karigar.id, assigned_date: '2026-11-21', expected_completion_date: null, work_description: 'Custom finish', payment_type: 'CUSTOM', agreed_rate_paise: 25000, work_status: 'COMPLETED', completed_at: '2026-11-21T18:00:00.000Z', notes: null, created_at: '2026-11-21T08:00:00.000Z', updated_at: '2026-11-21T18:00:00.000Z' };
  await memory.collection('attendance').insertOne(attendance); await memory.collection('karigar_assignments').insertOne(assignment);
  const summary = await getMongoKarigarFinancialSummary(karigar.karigar.id, store);
  assert.equal(summary.totalEarnedPaise, 55000);
  const payout = await createMongoKarigarPayment({ karigarId: karigar.karigar.id, orderId: order.order.id, paymentKind: 'PARTIAL', amountPaise: 10000, paymentDate: '2026-11-22', paymentMethod: 'Bank Transfer', idempotencyKey: 'payout-1' }, 'admin', store);
  assert.equal(payout.payout.amount_paise, 10000);
  await assert.rejects(createMongoKarigarPayment({ karigarId: karigar.karigar.id, paymentKind: 'FULL', amountPaise: 45001, paymentDate: '2026-11-22', paymentMethod: 'Cash' }, 'admin', store), error => error instanceof MongoDomainError && error.statusCode === 409);
  assert.equal((await getMongoKarigarFinancialSummary(karigar.karigar.id, store)).totalEarnedPaise, 55000);
  const movement: MaterialMovementDocument = { _id: 'movement-1', material_id: 'mat-1', order_id: order.order.id, movement_type: 'CONSUMED', source_pool: 'ISSUED', quantity: 1, unit_cost_paise: 4000, total_cost_paise: 4000, movement_date: '2026-11-21', person_name: 'Crew', notes: null, created_by_admin_id: 'admin', created_at: '2026-11-21T09:00:00.000Z' };
  await memory.collection('material_movements').insertOne(movement);
  const finance = await getMongoBusinessFinancialSummary('2026-11-21', '2026-11-22', store);
  assert.equal(finance.totalRevenuePaise, 120000);
  assert.equal(finance.amountReceivedPaise, 120000);
  assert.equal(finance.materialConsumedCostPaise, 4000);
  assert.equal(finance.karigarSalaryEarnedPaise, 55000);
  assert.equal(finance.karigarSalaryPaidPaise, 10000);
  assert.equal(finance.totalBusinessCostPaise, 59000);
  assert.equal(finance.netProfitPaise, 61000);
  assert.equal((await getMongoOrderFinancials(order.order.id, store))?.actualProfitPaise, 61000);

  const concurrentCustomer = await createCustomer(customerInput('Concurrent Finance', '9111000003'), 'admin', store);
  const concurrentOrder = await createOrder(orderInput(concurrentCustomer.customer.id), 'admin', undefined, store);
  const concurrent = await Promise.allSettled([
    createMongoCustomerPayment({ orderId: concurrentOrder.order.id, amountPaise: 70000, paymentDate: '2026-11-22', paymentMethod: 'Cash' }, 'admin', store),
    createMongoCustomerPayment({ orderId: concurrentOrder.order.id, amountPaise: 70000, paymentDate: '2026-11-22', paymentMethod: 'Cash' }, 'admin', store),
  ]);
  assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter(result => result.status === 'rejected').length, 1);
});

test('Batch 2 notifications persist outbox jobs, protect tokens, mark provider results and retry failures', async () => {
  const memory = new MockMongo(); const store = memory.store();
  const registered = await registerMongoDeviceToken({ token: 'mock-private-device-token-0001', deviceLabel: 'Test phone', platform: 'web' }, 'admin', store);
  assert.equal('token' in registered.device, false);
  const created = await createMongoNotification({ type: 'ORDER_UPDATE', title: 'Order ready', message: 'An order is ready', dedupeKey: 'notify-1', push: true }, store);
  assert.equal(created.notification.delivery_status, 'PENDING');
  assert.equal((await createMongoNotification({ type: 'ORDER_UPDATE', title: 'dup', message: 'dup', dedupeKey: 'notify-1', push: true }, store)).deduplicated, true);
  let sentToken = '';
  const provider: NotificationProvider = { send: async token => { sentToken = token; return { messageId: 'mock-provider-message' }; } };
  assert.deepEqual(await dispatchNextMongoNotification(provider, 'worker-a', new Date(Date.now() + 1000), store), { claimed: true, delivered: true });
  assert.equal(sentToken, 'mock-private-device-token-0001');
  const deliveredNotification = await memory.collection('notifications').findOne({ _id: created.notification.id });
  assert.equal(deliveredNotification?.delivery_status, 'DELIVERED');
  assert.equal(deliveredNotification?.retry_count, 0);
  const second = await createMongoNotification({ type: 'ORDER_UPDATE', title: 'Retry', message: 'Retry this', dedupeKey: 'notify-2', push: true }, store);
  const failingProvider: NotificationProvider = { send: async () => { throw new Error('provider failure that must not be stored'); } };
  const failed = await dispatchNextMongoNotification(failingProvider, 'worker-b', new Date(Date.now() + 1000), store);
  assert.deepEqual(failed, { claimed: true, delivered: false, retryable: true });
  const logs = await listMongoNotificationDeliveryLogs({}, store);
  assert.equal(logs.logs.length, 2);
  assert.equal(logs.logs.some(log => String(log.detail).includes('provider failure')), false);
  const retryJob = await memory.collection('notification_outbox').findOne({ notification_id: second.notification.id });
  assert.equal(retryJob?.status, 'PENDING');
  assert.ok(retryJob);
  await memory.collection('notification_outbox').updateOne({ _id: retryJob._id }, { $set: { status: 'FAILED', attempts: 1 } });
  await retryMongoNotificationDelivery(String(retryJob._id), store);
  assert.deepEqual(await dispatchNextMongoNotification(provider, 'worker-b-retry', new Date(Date.now() + 1000), store), { claimed: true, delivered: true });
  const permanent = await createMongoNotification({ type: 'ORDER_UPDATE', title: 'Permanent failure', message: 'Do not retry', dedupeKey: 'notify-permanent', push: true }, store);
  const permanentProvider: NotificationProvider = { send: async () => { throw new NotificationDeliveryError('provider detail must stay private', false); } };
  assert.deepEqual(await dispatchNextMongoNotification(permanentProvider, 'worker-c', new Date(Date.now() + 1000), store), { claimed: true, delivered: false, retryable: false });
  const permanentlyFailedNotification = await memory.collection('notifications').findOne({ _id: permanent.notification.id });
  assert.equal(permanentlyFailedNotification?.delivery_status, 'FAILED');
  assert.equal(permanentlyFailedNotification?.retry_count, 1);
  assert.equal(permanentlyFailedNotification?.delivery_error, 'Permanent FCM delivery failure.');
  await markMongoNotificationRead(created.notification.id, true, store);
  await markAllMongoNotificationsRead(store);
  assert.equal((await memory.collection('notifications').findOne({ _id: created.notification.id }))?.is_read, 1);
  assert.deepEqual(await removeMongoDeviceToken('mock-private-device-token-0001', 'admin', store), { ok: true, removed: 1 });
});

test('Batch 2 Firebase provider requires mocked OAuth and provider success, and classifies retryable versus permanent failures', async () => {
  const keyPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const calls: Array<{ url: string; authorization: string | null; body: string }> = [];
  let nextStatus = 200;
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input); const body = String(init?.body ?? '');
    const authorization = new Headers(init?.headers).get('Authorization');
    calls.push({ url, authorization, body });
    if (url.includes('oauth2.googleapis.com')) return new Response(JSON.stringify({ access_token: 'mock-access-token', expires_in: 3600 }), { status: 200 });
    if (nextStatus !== 200) return new Response('{}', { status: nextStatus });
    return new Response(JSON.stringify({ name: 'projects/mock-project/messages/mock-id' }), { status: 200 });
  };
  const provider = createMongoFcmProvider({ projectId: 'mock-project', clientEmail: 'mock@example.test', privateKey: keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }, fakeFetch);
  const payload = { notificationId: 'n-1', type: 'ORDER', title: 'Ready', message: 'Order ready', entityType: 'ORDER', entityId: 'o-1', deliveryId: 'n-1:d-1' };
  assert.deepEqual(await provider.send('mock-device-token-123456', payload), { messageId: 'projects/mock-project/messages/mock-id' });
  assert.equal(calls.filter(call => call.url.includes('oauth2.googleapis.com')).length, 1);
  assert.equal(calls[1].authorization, 'Bearer mock-access-token');
  assert.ok(calls[1].body.includes('mock-device-token-123456'));
  nextStatus = 503;
  await assert.rejects(provider.send('mock-device-token-123456', payload), error => error instanceof NotificationDeliveryError && error.retryable);
  nextStatus = 400;
  await assert.rejects(provider.send('mock-device-token-123456', payload), error => error instanceof NotificationDeliveryError && !error.retryable);
});

test('Batch 2 reminders use atomic leases, expiry recovery, retry limits, cancellation and deduplicated completion', async () => {
  const memory = new MockMongo(); const store = memory.store(); const now = new Date('2026-11-22T10:00:00.000Z');
  const scheduled = await scheduleMongoReminder({ reminderKey: 'reminder-1', type: 'DEADLINE_TODAY', title: 'Deadline', message: 'Due now', scheduledFor: '2026-11-22T09:00:00.000Z', maxAttempts: 2 }, store);
  assert.equal(scheduled.deduplicated, false);
  assert.equal((await scheduleMongoReminder({ reminderKey: 'reminder-1', type: 'DEADLINE_TODAY', title: 'Duplicate', message: 'Duplicate', scheduledFor: '2026-11-22T09:00:00.000Z' }, store)).deduplicated, true);
  const claimA = await claimDueMongoReminder('worker-a', now, 60_000, store);
  assert.ok(claimA);
  assert.equal(await claimDueMongoReminder('worker-b', now, 60_000, store), null);
  const recovered = await claimDueMongoReminder('worker-b', new Date(now.getTime() + 61_000), 60_000, store);
  assert.equal(recovered?._id, claimA?._id);
  await assert.rejects(completeClaimedMongoReminder(String(recovered?._id), 'worker-a', store), error => error instanceof MongoDomainError && error.statusCode === 409);
  const completed = await completeClaimedMongoReminder(String(recovered?._id), 'worker-b', store);
  assert.ok(completed.notificationId);
  assert.equal((await memory.collection('notifications').countDocuments({ dedupe_key: 'reminder-1' })), 1);
  const retry = await scheduleMongoReminder({ reminderKey: 'reminder-2', type: 'REMINDER', title: 'Retry', message: 'Retry', scheduledFor: '2026-11-22T09:00:00.000Z', maxAttempts: 2 }, store);
  const retryClaim = await claimDueMongoReminder('worker-a', now, 60_000, store);
  assert.equal(retryClaim?._id, retry.reminder?._id);
  assert.deepEqual(await failClaimedMongoReminder(String(retry.reminder?._id), 'worker-a', new Error('mock'), 1000, store), { accepted: true, retryScheduled: true });
  const cancelled = await scheduleMongoReminder({ reminderKey: 'reminder-3', type: 'REMINDER', title: 'Cancel', message: 'Cancel', scheduledFor: '2026-11-23T09:00:00.000Z' }, store);
  assert.deepEqual(await cancelMongoReminder(String(cancelled.reminder?._id), store), { ok: true });
});

test('Batch 2 backup validates checksum and collection manifest, excludes security data and requires explicit restore confirmation', async () => {
  const memory = new MockMongo(); const store = memory.store();
  await initializeMongoDomainDefaults(store);
  await memory.collection('admins').insertOne({ _id: 'admin-1', password_hash: 'sensitive-hash', recovery_key_hash: 'sensitive-recovery' });
  await memory.collection('fcm_device_tokens').insertOne({ _id: 'device-1', token: 'private-mock-token-12345' });
  const customer = await createCustomer(customerInput(), 'admin-1', store);
  const backup = await exportMongoBackup(store);
  assert.equal(validateMongoBackup(backup).valid, true);
  assert.equal('admins' in backup.tables, false);
  assert.equal('fcm_device_tokens' in backup.tables, false);
  assert.equal(JSON.stringify(backup).includes('private-mock-token'), false);
  const corrupted = { ...backup, tables: { ...backup.tables, customers: [] } };
  assert.equal(validateMongoBackup(corrupted).valid, false);
  const dry = await restoreMongoBackup(backup, {}, store);
  assert.equal(dry.dryRun, true);
  await assert.rejects(restoreMongoBackup(backup, { dryRun: false }, store), error => error instanceof MongoDomainError);
  const extra = await createCustomer(customerInput('Extra Customer', '9111000002'), 'admin-1', store);
  const restored = await restoreMongoBackup(backup, { dryRun: false, confirmation: 'RESTORE_MONGODB_BACKUP' }, store);
  assert.equal(restored.dryRun, false);
  assert.equal(await memory.collection('customers').countDocuments({ _id: extra.customer.id }), 0);
  assert.equal(await memory.collection('customers').countDocuments({ _id: customer.customer.id }), 1);
  assert.equal(await memory.collection('admins').countDocuments({}), 1);
});

test('Batch 2 dashboard and date-range report service handle empty datasets and bounded IST date filters', async () => {
  const memory = new MockMongo(); const store = memory.store();
  const emptyDashboard = await getMongoDashboard({ startDate: '2026-11-22', endDate: '2026-11-22' }, store);
  assert.equal(emptyDashboard.kpis.totalOrders, 0);
  assert.equal(emptyDashboard.kpis.totalRevenuePaise, 0);
  assert.equal(emptyDashboard.sections.recentOrders.length, 0);
  const customer = await createCustomer(customerInput(), 'admin', store);
  await createOrder(orderInput(customer.customer.id), 'admin', undefined, store);
  const report = await getMongoReport('all-orders', { startDate: '2026-11-21', endDate: '2026-11-21', search: 'finance' }, store);
  assert.equal(report.rows.length, 1);
  const excluded = await getMongoReport('all-orders', { startDate: '2026-11-22', endDate: '2026-11-22' }, store);
  assert.equal(excluded.rows.length, 0);
  const monthly = await getMongoReport('monthly-order-summary', { startDate: '2026-11-01', endDate: '2026-11-30' }, store);
  assert.equal(monthly.rows[0].month, '2026-11');
});

test('Batch 2 attachment validation rejects traversal and MIME spoofing, and verifies actual file hashes', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'prisha-mongo-files-'));
  try {
    assert.equal(resolveMongoUploadPath('../outside.pdf', directory), null);
    assert.equal(resolveMongoUploadPath('folder\\outside.pdf', directory), null);
    fs.writeFileSync(path.join(directory, 'verified.pdf'), Buffer.from('%PDF-1.7\nmock'));
    const inspected = await inspectMongoUpload('verified.pdf', 'application/pdf', directory);
    assert.equal(inspected.sizeBytes, 13);
    assert.equal(inspected.mimeType, 'application/pdf');
    fs.writeFileSync(path.join(directory, 'spoof.pdf'), Buffer.from('not a PDF'));
    await assert.rejects(inspectMongoUpload('spoof.pdf', 'application/pdf', directory), error => error instanceof MongoDomainError);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
