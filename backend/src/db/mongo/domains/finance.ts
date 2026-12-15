import { z } from 'zod';
import type { ClientSession, Document, Filter } from 'mongodb';
import type { CustomerDocument, CustomerPaymentDocument, ExpenseAuditDocument, ExpenseDocument, KarigarAssignmentDocument, KarigarDocument, KarigarPaymentDocument, MaterialMovementDocument, AttendanceDocument, OrderDocument } from './models';
import { defaultMongoDomainStore, MongoDomainError, newMongoId, nextMongoSequentialCode, normalizeDomainWriteError, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import { getBusinessSettings } from './settings';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const emptyToNull = (val: unknown) => (val === '' ? null : val);
const expenseSchema = z.object({
  title: z.string().trim().min(2).max(160), category: z.string().trim().min(1).max(60),
  amountPaise: z.coerce.number().int().positive(), expenseDate: dateSchema,
  paymentMethod: z.string().trim().min(1).max(40), paidTo: z.string().trim().min(1).max(120),
  description: z.preprocess(emptyToNull, z.string().trim().max(800).nullable().optional()),
  orderId: z.preprocess(emptyToNull, z.string().nullable().optional()),
  notes: z.preprocess(emptyToNull, z.string().trim().max(500).nullable().optional()),
  receiptPath: z.string().max(255).refine(value => !value.includes('/') && !value.includes('\\') && !value.includes('..')).nullable().optional(),
  receiptGridfsFileId: z.string().max(120).nullable().optional(),
  removeReceipt: z.preprocess(value => (value === 'true' ? true : value === 'false' ? false : value), z.boolean()).optional(),
  editReason: z.string().trim().max(400).optional(),
});
export type ExpenseInput = z.infer<typeof expenseSchema>;

function expenseData(body: ExpenseInput, previous?: ExpenseDocument) {
  let receiptPath: string | null;
  let receiptGridfsFileId: string | null;
  if (body.receiptPath !== undefined) {
    receiptPath = body.receiptPath ?? null;
    receiptGridfsFileId = body.receiptGridfsFileId ?? null;
  } else if (body.removeReceipt) {
    receiptPath = null;
    receiptGridfsFileId = null;
  } else {
    receiptPath = previous?.receipt_path ?? null;
    receiptGridfsFileId = previous?.receipt_gridfs_file_id ?? null;
  }

  return {
    title: body.title, category: body.category, amount_paise: body.amountPaise,
    expense_date: body.expenseDate, payment_method: body.paymentMethod, paid_to: body.paidTo,
    description: body.description === undefined ? previous?.description ?? null : body.description,
    order_id: body.orderId === undefined ? previous?.order_id ?? null : body.orderId,
    notes: body.notes === undefined ? previous?.notes ?? null : body.notes,
    receipt_path: receiptPath,
    receipt_gridfs_file_id: receiptGridfsFileId,
  };
}

async function auditExpense(store: MongoDomainStore, expense: ExpenseDocument, previous: ExpenseDocument | null, reason: string, adminId: string, session: ClientSession) {
  const logs = store.database().collection<ExpenseAuditDocument>('expense_audit_logs');
  await logs.insertOne({ _id: newMongoId(), expense_id: expense._id, previous_json: JSON.stringify(previous), new_json: JSON.stringify(expense), reason, changed_by_admin_id: adminId, created_at: new Date().toISOString() }, { session });
}

async function validateOrder(store: MongoDomainStore, orderId: string | null | undefined, session?: ClientSession) {
  if (!orderId) return;
  const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: orderId, is_deleted: 0 }, { session });
  if (!order) throw new MongoDomainError('Linked order not found.', 404, 'not_found');
}

export async function createMongoExpense(input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = expenseSchema.parse(input);
  return runDomainTransaction(store, async session => {
    await validateOrder(store, body.orderId, session);
    const now = new Date().toISOString();
    const document: ExpenseDocument = { _id: newMongoId(), expense_code: await nextMongoSequentialCode(store, 'EXP', 'EXP', 4, session), ...expenseData(body), is_deleted: 0, is_demo: 0, created_by_admin_id: adminId, created_at: now, updated_at: now };
    await store.database().collection<ExpenseDocument>('expenses').insertOne(document, { session });
    await auditExpense(store, document, null, 'Created expense record', adminId, session);
    await writeMongoActivity(store, { adminId, action: 'EXPENSE_CREATED', entityType: 'EXPENSE', entityId: document._id, summary: `Recorded expense ${document.expense_code}: ${document.title}`, metadata: { orderId: document.order_id } }, session);
    return { expense: toApiDocument(document) };
  });
}

export async function listMongoExpenses(options: { search?: string; category?: string; orderId?: string; scope?: 'all' | 'order' | 'overhead'; startDate?: string; endDate?: string; limit?: number; skip?: number } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<ExpenseDocument> = { is_deleted: 0 };
  if (options.category) filter.category = options.category;
  if (options.orderId) filter.order_id = options.orderId;
  if (options.scope === 'order') filter.order_id = { $type: 'string' };
  if (options.scope === 'overhead') filter.order_id = null;
  if (options.startDate || options.endDate) {
    const date: { $gte?: string; $lte?: string } = {};
    if (options.startDate) date.$gte = dateSchema.parse(options.startDate);
    if (options.endDate) date.$lte = dateSchema.parse(options.endDate);
    filter.expense_date = date;
  }
  if (options.search?.trim()) {
    const rx = new RegExp(options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ title: rx }, { expense_code: rx }, { paid_to: rx }, { description: rx }];
  }
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
  const collection = store.database().collection<ExpenseDocument>('expenses');
  const [expenses, totals] = await Promise.all([
    collection.find(filter).sort({ expense_date: -1, created_at: -1 }).skip(Math.max(0, options.skip ?? 0)).limit(limit).toArray(),
    collection.aggregate<{ _id: null; total: number; orderTotal: number }>([
      { $match: filter }, { $group: { _id: null, total: { $sum: '$amount_paise' }, orderTotal: { $sum: { $cond: [{ $ne: ['$order_id', null] }, '$amount_paise', 0] } } } },
    ]).toArray(),
  ]);
  const totalPaise = Number(totals[0]?.total ?? 0); const orderTotalPaise = Number(totals[0]?.orderTotal ?? 0);
  return { expenses: expenses.map(toApiDocument), totals: { totalPaise, orderTotalPaise, overheadTotalPaise: totalPaise - orderTotalPaise } };
}

export async function updateMongoExpense(id: string, input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = expenseSchema.parse(input);
  return runDomainTransaction(store, async session => {
    const collection = store.database().collection<ExpenseDocument>('expenses');
    const existing = await collection.findOne({ _id: id, is_deleted: 0 }, { session });
    if (!existing) throw new MongoDomainError('Expense not found.', 404, 'not_found');
    await validateOrder(store, body.orderId === undefined ? existing.order_id : body.orderId, session);
    const updated: ExpenseDocument = { ...existing, ...expenseData(body, existing), updated_at: new Date().toISOString() };
    await collection.replaceOne({ _id: id, is_deleted: 0 }, updated, { session });
    await auditExpense(store, updated, existing, body.editReason || 'Updated expense record', adminId, session);
    await writeMongoActivity(store, { adminId, action: 'EXPENSE_UPDATED', entityType: 'EXPENSE', entityId: id, summary: `Edited expense ${existing.expense_code} (${updated.title})` }, session);
    return { expense: toApiDocument(updated) };
  });
}

export async function archiveMongoExpense(id: string, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  return runDomainTransaction(store, async session => {
    const collection = store.database().collection<ExpenseDocument>('expenses');
    const previous = await collection.findOne({ _id: id, is_deleted: 0 }, { session });
    if (!previous) throw new MongoDomainError('Expense not found.', 404, 'not_found');
    const updated = { ...previous, is_deleted: 1, updated_at: new Date().toISOString() };
    await collection.replaceOne({ _id: id, is_deleted: 0 }, updated, { session });
    await auditExpense(store, updated, previous, 'Soft deleted expense', adminId, session);
    await writeMongoActivity(store, { adminId, action: 'EXPENSE_SOFT_DELETED', entityType: 'EXPENSE', entityId: id, summary: `Archived expense ${previous.expense_code}` }, session);
    return { ok: true };
  });
}

export async function listMongoExpenseAudit(id: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const auditLogs = await store.database().collection<ExpenseAuditDocument>('expense_audit_logs').find({ expense_id: id }).sort({ created_at: -1 }).toArray();
  return { auditLogs: auditLogs.map(toApiDocument) };
}

export async function listMongoExpenseCategories(store: MongoDomainStore = defaultMongoDomainStore) {
  return (await getBusinessSettings(store)).expenseCategories;
}

const customerPaymentSchema = z.object({ orderId: z.string().min(1), paymentKind: z.enum(['ADVANCE', 'PARTIAL', 'FINAL', 'REFUND']).default('PARTIAL'), amountPaise: z.coerce.number().int().positive(), paymentDate: dateSchema, paymentMethod: z.string().trim().min(1).max(40), transactionRef: z.string().max(120).nullable().optional(), idempotencyKey: z.string().trim().min(1).max(120).nullable().optional(), notes: z.string().max(500).nullable().optional() });
const karigarPaymentSchema = z.object({ karigarId: z.string().min(1), orderId: z.string().nullable().optional(), paymentKind: z.enum(['ADVANCE', 'PARTIAL', 'FULL', 'ADJUSTMENT']).default('PARTIAL'), amountPaise: z.coerce.number().int().positive(), paymentDate: dateSchema, paymentMethod: z.string().trim().min(1).max(40), referenceNumber: z.string().max(120).nullable().optional(), idempotencyKey: z.string().trim().min(1).max(120).nullable().optional(), notes: z.string().max(500).nullable().optional() });

async function acquireFinancialLock(store: MongoDomainStore, key: string, session: ClientSession) {
  const locks = store.database().collection<Document & { _id: string; next_seq: number }>('code_counters');
  try { await locks.updateOne({ _id: key }, { $setOnInsert: { next_seq: 0 } }, { upsert: true }); }
  catch (error) { if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 11000)) throw error; }
  await locks.updateOne({ _id: key }, { $inc: { next_seq: 1 } }, { session });
}

async function customerNetReceived(store: MongoDomainStore, orderId: string, session?: ClientSession): Promise<number> {
  const rows = await store.database().collection<CustomerPaymentDocument>('customer_payments').find({ order_id: orderId, is_reversed: 0 }, { session }).toArray();
  return rows.reduce((sum, row) => sum + (row.payment_kind === 'REFUND' ? -row.amount_paise : row.amount_paise), 0);
}

export async function createMongoCustomerPayment(input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = customerPaymentSchema.parse(input);
  try {
    return await runDomainTransaction(store, async session => {
      if (body.idempotencyKey) {
        const duplicate = await store.database().collection<CustomerPaymentDocument>('customer_payments').findOne({ idempotency_key: body.idempotencyKey }, { session });
        if (duplicate) return { payment: toApiDocument(duplicate), deduplicated: true };
      }
      await acquireFinancialLock(store, `FIN-ORDER-${body.orderId}`, session);
      const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: body.orderId, is_deleted: 0 }, { session });
      if (!order) throw new MongoDomainError('Order not found.', 404, 'not_found');
      const customer = await store.database().collection<CustomerDocument>('customers').findOne({ _id: order.customer_id }, { session });
      if (!customer) throw new MongoDomainError('Order customer not found.', 409, 'conflict');
      const netReceived = await customerNetReceived(store, order._id, session);
      if (body.paymentKind === 'REFUND') {
        if (body.amountPaise > Math.max(0, netReceived)) throw new MongoDomainError('Refund cannot exceed net customer collections.', 409, 'conflict');
      } else if (netReceived + body.amountPaise > order.agreed_total_paise) {
        throw new MongoDomainError('Payment exceeds the remaining order balance.', 409, 'conflict');
      }
      const payment: CustomerPaymentDocument = { _id: newMongoId(), payment_code: await nextMongoSequentialCode(store, 'CPAY', 'CPAY', 4, session), order_id: order._id, customer_id: customer._id, payment_kind: body.paymentKind, amount_paise: body.amountPaise, payment_date: body.paymentDate, payment_method: body.paymentMethod, transaction_ref: body.transactionRef ?? null, idempotency_key: body.idempotencyKey ?? null, notes: body.notes ?? null, is_reversed: 0, reversed_reason: null, reversed_at: null, created_by_admin_id: adminId, created_at: new Date().toISOString() };
      await store.database().collection<CustomerPaymentDocument>('customer_payments').insertOne(payment, { session });
      await writeMongoActivity(store, { adminId, action: 'CUSTOMER_PAYMENT_RECORDED', entityType: 'ORDER', entityId: order._id, summary: `Recorded ${payment.payment_kind} payment ${payment.payment_code} for ${order.order_code}` }, session);
      return { payment: toApiDocument(payment), deduplicated: false };
    });
  } catch (error) { normalizeDomainWriteError(error); }
}

export async function reverseMongoCustomerPayment(id: string, reason: string, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const cleanReason = z.string().trim().min(3).max(400).parse(reason);
  return runDomainTransaction(store, async session => {
    const payments = store.database().collection<CustomerPaymentDocument>('customer_payments');
    const current = await payments.findOne({ _id: id }, { session });
    if (!current) throw new MongoDomainError('Payment not found.', 404, 'not_found');
    if (current.is_reversed) throw new MongoDomainError('Payment is already reversed.', 409, 'conflict');
    await acquireFinancialLock(store, `FIN-ORDER-${current.order_id}`, session);
    const result = await payments.updateOne({ _id: id, is_reversed: 0 }, { $set: { is_reversed: 1, reversed_reason: cleanReason, reversed_at: new Date().toISOString() } }, { session });
    if (result.modifiedCount !== 1) throw new MongoDomainError('Payment was concurrently reversed.', 409, 'conflict');
    await writeMongoActivity(store, { adminId, action: 'CUSTOMER_PAYMENT_REVERSED', entityType: 'ORDER', entityId: current.order_id, summary: `Reversed customer payment ${current.payment_code}: ${cleanReason}` }, session);
    return { ok: true };
  });
}

export async function listMongoCustomerPayments(options: { customerId?: string; orderId?: string; startDate?: string; endDate?: string; limit?: number; skip?: number } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<CustomerPaymentDocument> = {};
  if (options.customerId) filter.customer_id = options.customerId;
  if (options.orderId) filter.order_id = options.orderId;
  if (options.startDate || options.endDate) filter.payment_date = { ...(options.startDate ? { $gte: dateSchema.parse(options.startDate) } : {}), ...(options.endDate ? { $lte: dateSchema.parse(options.endDate) } : {}) };
  const collection = store.database().collection<CustomerPaymentDocument>('customer_payments');
  const [payments, totalRows] = await Promise.all([
    collection.find(filter).sort({ payment_date: -1, created_at: -1 }).skip(Math.max(0, options.skip ?? 0)).limit(Math.max(1, Math.min(options.limit ?? 500, 1000))).toArray(),
    collection.aggregate<{ _id: null; total: number }>([
      { $match: { ...filter, is_reversed: 0 } },
      { $group: { _id: null, total: { $sum: { $multiply: ['$amount_paise', { $cond: [{ $eq: ['$payment_kind', 'REFUND'] }, -1, 1] }] } } } },
    ]).toArray(),
  ]);
  const orderIds = [...new Set(payments.map(payment => payment.order_id))];
  const customerIds = [...new Set(payments.map(payment => payment.customer_id))];
  const [orders, customers] = await Promise.all([
    store.database().collection<OrderDocument>('orders').find({ _id: { $in: orderIds } }).toArray(),
    store.database().collection<CustomerDocument>('customers').find({ _id: { $in: customerIds } }).toArray(),
  ]);
  const orderById = new Map(orders.map(order => [order._id, order])); const customerById = new Map(customers.map(customer => [customer._id, customer]));
  const enrichedPayments = payments.map(payment => ({ ...toApiDocument(payment), order_code: orderById.get(payment.order_id)?.order_code ?? null, order_title: orderById.get(payment.order_id)?.title ?? null, agreed_total_paise: orderById.get(payment.order_id)?.agreed_total_paise ?? null, customer_code: customerById.get(payment.customer_id)?.customer_code ?? null, customer_name: customerById.get(payment.customer_id)?.full_name ?? null, primary_mobile: customerById.get(payment.customer_id)?.primary_mobile ?? null }));
  return { payments: enrichedPayments, totalCollectedPaise: Number(totalRows[0]?.total ?? 0) };
}

export async function getMongoCustomerLedger(customerId: string, options: { startDate?: string; endDate?: string } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const customer = await store.database().collection<CustomerDocument>('customers').findOne({ _id: customerId });
  if (!customer) throw new MongoDomainError('Customer not found.', 404, 'not_found');
  const orderFilter: Filter<OrderDocument> = { customer_id: customerId, is_deleted: 0 };
  if (options.startDate || options.endDate) orderFilter.order_date = { ...(options.startDate ? { $gte: dateSchema.parse(options.startDate) } : {}), ...(options.endDate ? { $lte: dateSchema.parse(options.endDate) } : {}) };
  const orders = await store.database().collection<OrderDocument>('orders').find(orderFilter).sort({ order_date: -1 }).toArray();
  const payments = await store.database().collection<CustomerPaymentDocument>('customer_payments').find({ customer_id: customerId, ...(options.startDate || options.endDate ? { payment_date: { ...(options.startDate ? { $gte: dateSchema.parse(options.startDate) } : {}), ...(options.endDate ? { $lte: dateSchema.parse(options.endDate) } : {}) } } : {}) }).sort({ payment_date: -1, created_at: -1 }).toArray();
  const billedPaise = orders.filter(order => order.status !== 'CANCELLED').reduce((sum, order) => sum + order.agreed_total_paise, 0);
  const collectedPaise = payments.filter(payment => payment.is_reversed === 0).reduce((sum, payment) => sum + (payment.payment_kind === 'REFUND' ? -payment.amount_paise : payment.amount_paise), 0);
  return { customer: toApiDocument(customer), orders: orders.map(toApiDocument), payments: payments.map(toApiDocument), billedPaise, collectedPaise, outstandingPaise: Math.max(0, billedPaise - collectedPaise) };
}

async function karigarEarned(store: MongoDomainStore, karigarId: string, session?: ClientSession) {
  const [attendanceRows, assignmentRows, paymentRows] = await Promise.all([
    store.database().collection<AttendanceDocument>('attendance').aggregate<{ _id: null; earned: number; fullDays: number; halfDays: number; absentDays: number; leaveDays: number }>([
      { $match: { karigar_id: karigarId } },
      { $group: { _id: null, earned: { $sum: '$earned_paise' }, fullDays: { $sum: { $cond: [{ $eq: ['$status', 'PRESENT'] }, 1, 0] } }, halfDays: { $sum: { $cond: [{ $eq: ['$status', 'HALF_DAY'] }, 1, 0] } }, absentDays: { $sum: { $cond: [{ $eq: ['$status', 'ABSENT'] }, 1, 0] } }, leaveDays: { $sum: { $cond: [{ $eq: ['$status', 'LEAVE'] }, 1, 0] } } } },
    ], { session }).toArray(),
    store.database().collection<KarigarAssignmentDocument>('karigar_assignments').aggregate<{ _id: null; fixed: number; custom: number }>([
      { $match: { karigar_id: karigarId, work_status: { $ne: 'CANCELLED' }, payment_type: { $in: ['FIXED_PER_ORDER', 'CUSTOM'] } } },
      { $group: { _id: null, fixed: { $sum: { $cond: [{ $eq: ['$payment_type', 'FIXED_PER_ORDER'] }, '$agreed_rate_paise', 0] } }, custom: { $sum: { $cond: [{ $eq: ['$payment_type', 'CUSTOM'] }, '$agreed_rate_paise', 0] } } } },
    ], { session }).toArray(),
    store.database().collection<KarigarPaymentDocument>('karigar_payments').aggregate<{ _id: null; paid: number }>([
      { $match: { karigar_id: karigarId, is_reversed: 0 } }, { $group: { _id: null, paid: { $sum: '$amount_paise' } } },
    ], { session }).toArray(),
  ]);
  const attendanceEarnedPaise = Number(attendanceRows[0]?.earned ?? 0);
  const fixedOrderEarnedPaise = Number(assignmentRows[0]?.fixed ?? 0);
  const customEarnedPaise = Number(assignmentRows[0]?.custom ?? 0);
  const totalPaidPaise = Number(paymentRows[0]?.paid ?? 0);
  return { attendanceEarnedPaise, fixedOrderEarnedPaise, customEarnedPaise, fullDays: Number(attendanceRows[0]?.fullDays ?? 0), halfDays: Number(attendanceRows[0]?.halfDays ?? 0), absentDays: Number(attendanceRows[0]?.absentDays ?? 0), leaveDays: Number(attendanceRows[0]?.leaveDays ?? 0), totalEarnedPaise: attendanceEarnedPaise + fixedOrderEarnedPaise + customEarnedPaise, totalPaidPaise, pendingBalancePaise: attendanceEarnedPaise + fixedOrderEarnedPaise + customEarnedPaise - totalPaidPaise };
}

async function karigarOrderBalance(store: MongoDomainStore, karigarId: string, orderId: string, session: ClientSession) {
  const [attendance, assignments, payments] = await Promise.all([
    sumField(store, 'attendance', { karigar_id: karigarId, order_id: orderId }, '$earned_paise', session),
    sumField(store, 'karigar_assignments', { karigar_id: karigarId, order_id: orderId, work_status: { $ne: 'CANCELLED' }, payment_type: { $in: ['FIXED_PER_ORDER', 'CUSTOM'] } }, '$agreed_rate_paise', session),
    sumField(store, 'karigar_payments', { karigar_id: karigarId, order_id: orderId, is_reversed: 0 }, '$amount_paise', session),
  ]);
  return attendance + assignments - payments;
}

export async function getMongoKarigarFinancialSummary(karigarId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const result = await karigarEarned(store, karigarId);
  return { karigarId, fullDays: result.fullDays, halfDays: result.halfDays, absentDays: result.absentDays, leaveDays: result.leaveDays, attendanceEarnedPaise: result.attendanceEarnedPaise, fixedOrderEarnedPaise: result.fixedOrderEarnedPaise, customEarnedPaise: result.customEarnedPaise, totalEarnedPaise: result.totalEarnedPaise, totalPaidPaise: result.totalPaidPaise, pendingBalancePaise: result.pendingBalancePaise, formulaDescription: 'Attendance earnings plus non-cancelled fixed/custom assignment rates; unreversed payouts are settlement only.' };
}

export async function createMongoKarigarPayment(input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = karigarPaymentSchema.parse(input);
  try {
    return await runDomainTransaction(store, async session => {
      if (body.idempotencyKey) {
        const duplicate = await store.database().collection<KarigarPaymentDocument>('karigar_payments').findOne({ idempotency_key: body.idempotencyKey }, { session });
        if (duplicate) return { payout: toApiDocument(duplicate), deduplicated: true };
      }
      await acquireFinancialLock(store, `FIN-KARIGAR-${body.karigarId}`, session);
      const karigar = await store.database().collection<KarigarDocument>('karigars').findOne({ _id: body.karigarId }, { session });
      if (!karigar) throw new MongoDomainError('Karigar not found.', 404, 'not_found');
      if (body.orderId) {
        const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: body.orderId, is_deleted: 0 }, { session });
        if (!order) throw new MongoDomainError('Order not found.', 404, 'not_found');
      }
      const current = await karigarEarned(store, body.karigarId, session);
      if (body.paymentKind !== 'ADVANCE' && body.paymentKind !== 'ADJUSTMENT' && body.amountPaise > Math.max(0, current.pendingBalancePaise)) throw new MongoDomainError('Payout exceeds the accrued unpaid balance.', 409, 'conflict');
      if (body.orderId && body.paymentKind !== 'ADVANCE' && body.paymentKind !== 'ADJUSTMENT' && body.amountPaise > Math.max(0, await karigarOrderBalance(store, body.karigarId, body.orderId, session))) throw new MongoDomainError('Payout exceeds the unpaid balance for this order.', 409, 'conflict');
      const payout: KarigarPaymentDocument = { _id: newMongoId(), payout_code: await nextMongoSequentialCode(store, 'KPAY', 'KPAY', 4, session), karigar_id: karigar._id, order_id: body.orderId ?? null, payment_kind: body.paymentKind, amount_paise: body.amountPaise, payment_date: body.paymentDate, payment_method: body.paymentMethod, reference_number: body.referenceNumber ?? null, idempotency_key: body.idempotencyKey ?? null, notes: body.notes ?? null, is_reversed: 0, reversed_reason: null, reversed_at: null, created_by_admin_id: adminId, created_at: new Date().toISOString() };
      await store.database().collection<KarigarPaymentDocument>('karigar_payments').insertOne(payout, { session });
      await writeMongoActivity(store, { adminId, action: 'KARIGAR_PAYMENT_RECORDED', entityType: 'KARIGAR', entityId: karigar._id, summary: `Paid ${karigar.full_name} ${payout.payout_code}: ${body.amountPaise} paise (${body.paymentKind})`, metadata: { orderId: payout.order_id } }, session);
      return { payout: toApiDocument(payout), deduplicated: false };
    });
  } catch (error) { normalizeDomainWriteError(error); }
}

export async function reverseMongoKarigarPayment(id: string, reason: string, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const cleanReason = z.string().trim().min(3).max(400).parse(reason);
  return runDomainTransaction(store, async session => {
    const payments = store.database().collection<KarigarPaymentDocument>('karigar_payments');
    const current = await payments.findOne({ _id: id }, { session });
    if (!current) throw new MongoDomainError('Payout not found.', 404, 'not_found');
    if (current.is_reversed) throw new MongoDomainError('Payout is already reversed.', 409, 'conflict');
    await acquireFinancialLock(store, `FIN-KARIGAR-${current.karigar_id}`, session);
    const result = await payments.updateOne({ _id: id, is_reversed: 0 }, { $set: { is_reversed: 1, reversed_reason: cleanReason, reversed_at: new Date().toISOString() } }, { session });
    if (result.modifiedCount !== 1) throw new MongoDomainError('Payout was concurrently reversed.', 409, 'conflict');
    await writeMongoActivity(store, { adminId, action: 'KARIGAR_PAYMENT_REVERSED', entityType: 'KARIGAR', entityId: current.karigar_id, summary: `Reversed karigar payout ${current.payout_code}: ${cleanReason}` }, session);
    return { ok: true };
  });
}

export async function listMongoKarigarPayments(options: { karigarId?: string; orderId?: string; startDate?: string; endDate?: string; limit?: number; skip?: number } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<KarigarPaymentDocument> = {};
  if (options.karigarId) filter.karigar_id = options.karigarId;
  if (options.orderId) filter.order_id = options.orderId;
  if (options.startDate || options.endDate) filter.payment_date = { ...(options.startDate ? { $gte: dateSchema.parse(options.startDate) } : {}), ...(options.endDate ? { $lte: dateSchema.parse(options.endDate) } : {}) };
  const [payouts, salarySummaries] = await Promise.all([
    store.database().collection<KarigarPaymentDocument>('karigar_payments').find(filter).sort({ payment_date: -1, created_at: -1 }).skip(Math.max(0, options.skip ?? 0)).limit(Math.max(1, Math.min(options.limit ?? 500, 1000))).toArray(),
    store.database().collection<KarigarDocument>('karigars').aggregate([
      { $match: { is_active: 1 } },
      { $lookup: { from: 'attendance', let: { karigarId: '$_id' }, pipeline: [{ $match: { $expr: { $eq: ['$karigar_id', '$$karigarId'] } } }, { $group: { _id: null, earned: { $sum: '$earned_paise' }, fullDays: { $sum: { $cond: [{ $eq: ['$status', 'PRESENT'] }, 1, 0] } }, halfDays: { $sum: { $cond: [{ $eq: ['$status', 'HALF_DAY'] }, 1, 0] } } } }], as: 'attendance_summary' } },
      { $lookup: { from: 'karigar_assignments', let: { karigarId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$karigar_id', '$$karigarId'] }, { $ne: ['$work_status', 'CANCELLED'] }, { $in: ['$payment_type', ['FIXED_PER_ORDER', 'CUSTOM']] }] } } }, { $group: { _id: null, fixed: { $sum: { $cond: [{ $eq: ['$payment_type', 'FIXED_PER_ORDER'] }, '$agreed_rate_paise', 0] } }, custom: { $sum: { $cond: [{ $eq: ['$payment_type', 'CUSTOM'] }, '$agreed_rate_paise', 0] } } } }], as: 'assignment_summary' } },
      { $lookup: { from: 'karigar_payments', let: { karigarId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$karigar_id', '$$karigarId'] }, { $eq: ['$is_reversed', 0] }] } } }, { $group: { _id: null, paid: { $sum: '$amount_paise' } } }], as: 'payment_summary' } },
      { $set: { attendanceEarned: { $ifNull: [{ $first: '$attendance_summary.earned' }, 0] }, fullDays: { $ifNull: [{ $first: '$attendance_summary.fullDays' }, 0] }, halfDays: { $ifNull: [{ $first: '$attendance_summary.halfDays' }, 0] }, fixedEarned: { $ifNull: [{ $first: '$assignment_summary.fixed' }, 0] }, customEarned: { $ifNull: [{ $first: '$assignment_summary.custom' }, 0] }, totalPaid: { $ifNull: [{ $first: '$payment_summary.paid' }, 0] } } },
      { $set: { totalEarned: { $add: ['$attendanceEarned', '$fixedEarned', '$customEarned'] } } }, { $set: { pending: { $subtract: ['$totalEarned', '$totalPaid'] } } },
      { $project: { _id: 0, karigarCode: '$karigar_code', fullName: '$full_name', mobile: 1, paymentType: '$payment_type', defaultRatePaise: '$default_rate_paise', fullDays: 1, halfDays: 1, attendanceEarnedPaise: '$attendanceEarned', fixedOrderEarnedPaise: '$fixedEarned', customEarnedPaise: '$customEarned', totalEarnedPaise: '$totalEarned', totalPaidPaise: '$totalPaid', pendingBalancePaise: '$pending', formulaDescription: 'Attendance earnings plus non-cancelled fixed/custom assignment rates; unreversed payouts are settlement only.' } },
      { $sort: { fullName: 1 } },
    ]).toArray(),
  ]);
  const karigarIds = [...new Set(payouts.map(payout => payout.karigar_id))]; const orderIds = [...new Set(payouts.flatMap(payout => payout.order_id ? [payout.order_id] : []))];
  const [karigars, orders] = await Promise.all([
    store.database().collection<KarigarDocument>('karigars').find({ _id: { $in: karigarIds } }).toArray(),
    store.database().collection<OrderDocument>('orders').find({ _id: { $in: orderIds } }).toArray(),
  ]);
  const karigarById = new Map(karigars.map(karigar => [karigar._id, karigar])); const orderById = new Map(orders.map(order => [order._id, order]));
  const enriched = payouts.map(payout => ({ ...toApiDocument(payout), karigar_code: karigarById.get(payout.karigar_id)?.karigar_code ?? null, karigar_name: karigarById.get(payout.karigar_id)?.full_name ?? null, payment_type: karigarById.get(payout.karigar_id)?.payment_type ?? null, order_code: payout.order_id ? orderById.get(payout.order_id)?.order_code ?? null : null, order_title: payout.order_id ? orderById.get(payout.order_id)?.title ?? null : null }));
  return { payouts: enriched, salarySummaries };
}

export async function getMongoKarigarLedger(karigarId: string, options: { startDate?: string; endDate?: string } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const karigar = await store.database().collection<KarigarDocument>('karigars').findOne({ _id: karigarId });
  if (!karigar) throw new MongoDomainError('Karigar not found.', 404, 'not_found');
  const attendance = await store.database().collection<AttendanceDocument>('attendance').find({ karigar_id: karigarId, ...(options.startDate || options.endDate ? { attendance_date: { ...(options.startDate ? { $gte: dateSchema.parse(options.startDate) } : {}), ...(options.endDate ? { $lte: dateSchema.parse(options.endDate) } : {}) } } : {}) }).sort({ attendance_date: -1 }).toArray();
  const assignments = await store.database().collection<KarigarAssignmentDocument>('karigar_assignments').find({ karigar_id: karigarId, work_status: { $ne: 'CANCELLED' }, ...(options.startDate || options.endDate ? { assigned_date: { ...(options.startDate ? { $gte: dateSchema.parse(options.startDate) } : {}), ...(options.endDate ? { $lte: dateSchema.parse(options.endDate) } : {}) } } : {}) }).sort({ assigned_date: -1 }).toArray();
  const payouts = await store.database().collection<KarigarPaymentDocument>('karigar_payments').find({ karigar_id: karigarId, ...(options.startDate || options.endDate ? { payment_date: { ...(options.startDate ? { $gte: dateSchema.parse(options.startDate) } : {}), ...(options.endDate ? { $lte: dateSchema.parse(options.endDate) } : {}) } } : {}) }).sort({ payment_date: -1, created_at: -1 }).toArray();
  const wagesPaise = attendance.reduce((sum, row) => sum + row.earned_paise, 0) + assignments.filter(row => row.payment_type === 'FIXED_PER_ORDER' || row.payment_type === 'CUSTOM').reduce((sum, row) => sum + row.agreed_rate_paise, 0);
  const payoutsPaise = payouts.filter(row => row.is_reversed === 0).reduce((sum, row) => sum + row.amount_paise, 0);
  return { karigar: toApiDocument(karigar), attendance: attendance.map(toApiDocument), assignments: assignments.map(toApiDocument), payouts: payouts.map(toApiDocument), wagesPaise, payoutsPaise, balancePaise: wagesPaise - payoutsPaise };
}

export interface MongoBusinessFinancialSummary {
  totalRevenuePaise: number; amountReceivedPaise: number; pendingCustomerPaymentsPaise: number;
  materialConsumedCostPaise: number; orderExpensesPaise: number; overheadExpensesPaise: number;
  totalExpensesPaise: number; karigarSalaryEarnedPaise: number; karigarSalaryPaidPaise: number;
  karigarSalaryPendingPaise: number; totalBusinessCostPaise: number; netProfitPaise: number;
}

function dateFilter(startDate: string | null, endDate: string | null, field: string): Document {
  if (!startDate || !endDate) return {};
  return { [field]: { $gte: dateSchema.parse(startDate), $lte: dateSchema.parse(endDate) } };
}

async function sumField(store: MongoDomainStore, collection: string, match: Document, expression: unknown = '$amount_paise', session?: ClientSession): Promise<number> {
  const rows = await store.database().collection<Document>(collection).aggregate<{ total: number }>([
    { $match: match }, { $group: { _id: null, total: { $sum: expression } } },
  ], { session }).toArray();
  return Number(rows[0]?.total ?? 0);
}

export async function getMongoBusinessFinancialSummary(startDate: string | null, endDate: string | null, store: MongoDomainStore = defaultMongoDomainStore): Promise<MongoBusinessFinancialSummary> {
  const periodOrder = dateFilter(startDate, endDate, 'order_date');
  const periodPay = dateFilter(startDate, endDate, 'payment_date');
  const periodMovement = dateFilter(startDate, endDate, 'movement_date');
  const periodExpense = dateFilter(startDate, endDate, 'expense_date');
  const periodAttendance = dateFilter(startDate, endDate, 'attendance_date');
  const periodAssignment = dateFilter(startDate, endDate, 'assigned_date');
  const orders = store.database().collection<OrderDocument>('orders');
  const orderFinancials = await orders.aggregate<{ _id: null; revenue: number; pending: number }>([
    { $match: { is_deleted: 0, status: { $ne: 'CANCELLED' }, ...periodOrder } },
    { $lookup: { from: 'customer_payments', let: { orderId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$order_id', '$$orderId'] }, { $eq: ['$is_reversed', 0] }] } } }, { $group: { _id: null, received: { $sum: { $multiply: ['$amount_paise', { $cond: [{ $eq: ['$payment_kind', 'REFUND'] }, -1, 1] }] } } } }], as: 'payment_summary' } },
    { $set: { received: { $ifNull: [{ $first: '$payment_summary.received' }, 0] } } },
    { $group: { _id: null, revenue: { $sum: '$agreed_total_paise' }, pending: { $sum: { $cond: [{ $gt: [{ $subtract: ['$agreed_total_paise', '$received'] }, 0] }, { $subtract: ['$agreed_total_paise', '$received'] }, 0] } } } },
  ]).toArray();
  const totalRevenuePaise = Number(orderFinancials[0]?.revenue ?? 0);
  const pendingCustomerPaymentsPaise = Number(orderFinancials[0]?.pending ?? 0);
  const collectionRows = await store.database().collection<CustomerPaymentDocument>('customer_payments').aggregate<{ _id: null; total: number }>([
    { $match: { is_reversed: 0, ...periodPay } },
    { $lookup: { from: 'orders', let: { orderId: '$order_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$_id', '$$orderId'] }, { $eq: ['$is_deleted', 0] }] } } }, { $project: { _id: 1 } }], as: 'active_order' } },
    { $match: { 'active_order.0': { $exists: true } } },
    { $group: { _id: null, total: { $sum: { $multiply: ['$amount_paise', { $cond: [{ $eq: ['$payment_kind', 'REFUND'] }, -1, 1] }] } } } },
  ]).toArray();
  const amountReceivedPaise = Number(collectionRows[0]?.total ?? 0);
  const materialConsumedCostPaise = await sumField(store, 'material_movements', { movement_type: { $in: ['CONSUMED', 'DAMAGED', 'LOST'] }, ...periodMovement }, '$total_cost_paise');
  const expenseRows = await store.database().collection<ExpenseDocument>('expenses').aggregate<{ _id: string | null; total: number }>([
    { $match: { is_deleted: 0, ...periodExpense } }, { $group: { _id: '$order_id', total: { $sum: '$amount_paise' } } },
  ]).toArray();
  const orderExpensesPaise = expenseRows.reduce((sum, row) => sum + (row._id ? row.total : 0), 0);
  const overheadExpensesPaise = expenseRows.reduce((sum, row) => sum + (row._id === null ? row.total : 0), 0);
  const attendanceEarned = await sumField(store, 'attendance', periodAttendance, '$earned_paise');
  const fixedEarned = await sumField(store, 'karigar_assignments', { work_status: { $ne: 'CANCELLED' }, payment_type: { $in: ['FIXED_PER_ORDER', 'CUSTOM'] }, ...periodAssignment }, '$agreed_rate_paise');
  const karigarSalaryEarnedPaise = attendanceEarned + fixedEarned;
  const karigarSalaryPaidPaise = await sumField(store, 'karigar_payments', { is_reversed: 0, ...periodPay });
  const allAttendanceEarned = await sumField(store, 'attendance', {} , '$earned_paise');
  const allFixedEarned = await sumField(store, 'karigar_assignments', { work_status: { $ne: 'CANCELLED' }, payment_type: { $in: ['FIXED_PER_ORDER', 'CUSTOM'] } }, '$agreed_rate_paise');
  const allPaid = await sumField(store, 'karigar_payments', { is_reversed: 0 });
  const karigarSalaryPendingPaise = Math.max(0, allAttendanceEarned + allFixedEarned - allPaid);
  const totalExpensesPaise = materialConsumedCostPaise + orderExpensesPaise + overheadExpensesPaise;
  const totalBusinessCostPaise = totalExpensesPaise + karigarSalaryEarnedPaise;
  return { totalRevenuePaise, amountReceivedPaise, pendingCustomerPaymentsPaise, materialConsumedCostPaise, orderExpensesPaise, overheadExpensesPaise, totalExpensesPaise, karigarSalaryEarnedPaise, karigarSalaryPaidPaise, karigarSalaryPendingPaise, totalBusinessCostPaise, netProfitPaise: totalRevenuePaise - totalBusinessCostPaise };
}

export async function getMongoOrderFinancials(orderId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: orderId, is_deleted: 0 });
  if (!order) return null;
  const paymentRows = await store.database().collection<CustomerPaymentDocument>('customer_payments').find({ order_id: orderId, is_reversed: 0 }).toArray();
  const receivedPaise = paymentRows.reduce((sum, payment) => sum + (payment.payment_kind === 'REFUND' ? -payment.amount_paise : payment.amount_paise), 0);
  const movements = await store.database().collection<MaterialMovementDocument>('material_movements').aggregate<{ _id: string; total: number }>([
    { $match: { order_id: orderId } }, { $group: { _id: '$movement_type', total: { $sum: '$total_cost_paise' } } },
  ]).toArray();
  let issued = 0; let returned = 0; let consumed = 0;
  for (const movement of movements) {
    if (movement._id === 'ISSUED') issued += movement.total;
    else if (movement._id === 'RETURNED_UNUSED') returned += movement.total;
    else if (['CONSUMED', 'DAMAGED', 'LOST'].includes(movement._id)) consumed += movement.total;
  }
  const orderExpensesPaise = await sumField(store, 'expenses', { order_id: orderId, is_deleted: 0 });
  const assigned = await sumField(store, 'karigar_assignments', { order_id: orderId, work_status: { $ne: 'CANCELLED' }, payment_type: { $in: ['FIXED_PER_ORDER', 'CUSTOM'] } }, '$agreed_rate_paise');
  const attendance = await sumField(store, 'attendance', { order_id: orderId }, '$earned_paise');
  const accruedKarigarLabourPaise = assigned + attendance;
  const karigarPaidForOrderPaise = await sumField(store, 'karigar_payments', { order_id: orderId, is_reversed: 0 });
  const revenuePaise = order.status === 'CANCELLED' ? 0 : order.agreed_total_paise;
  const totalOrderCostPaise = consumed + orderExpensesPaise + accruedKarigarLabourPaise;
  const estimate = order.estimated_cost_paise > 0 ? order.estimated_cost_paise : totalOrderCostPaise;
  return { orderId, revenuePaise, receivedPaise, pendingCustomerPaise: Math.max(0, revenuePaise - receivedPaise), materialIssuedValuePaise: Math.max(0, issued - returned - consumed), materialConsumedCostPaise: consumed, orderExpensesPaise, accruedKarigarLabourPaise, karigarPaidForOrderPaise, karigarPendingForOrderPaise: accruedKarigarLabourPaise - karigarPaidForOrderPaise, totalOrderCostPaise, estimatedCostPaise: order.estimated_cost_paise, estimatedProfitPaise: revenuePaise - estimate, actualProfitPaise: revenuePaise - totalOrderCostPaise, profitMarginPercent: revenuePaise > 0 ? Number((((revenuePaise - totalOrderCostPaise) / revenuePaise) * 100).toFixed(1)) : 0 };
}
