import { z } from 'zod';
import type { ClientSession, Document, Filter } from 'mongodb';
import { defaultMongoDomainStore, escapedSearch, MongoDomainError, newMongoId, nextMongoSequentialCode, normalizeDomainWriteError, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import type { CustomerDocument, OrderDocument } from './models';

export const customerInputSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  primaryMobile: z.string().trim().min(7).max(20),
  alternateMobile: z.string().trim().max(20).optional().nullable(),
  email: z.string().trim().email().optional().or(z.literal('')).nullable(),
  address: z.string().trim().max(300).optional().nullable(),
  city: z.string().trim().max(80).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export type CustomerInput = z.infer<typeof customerInputSchema>;

interface CustomerPaymentReadDocument extends Document {
  _id: string;
  order_id: string;
  customer_id: string;
  payment_kind: string;
  amount_paise: number;
  payment_date: string;
  created_at: string;
  is_reversed: number;
}

export interface CustomerListOptions {
  status?: 'active' | 'inactive' | 'all';
  search?: string;
  page?: number;
  limit?: number;
}

export async function listCustomers(
  options: CustomerListOptions = {},
  store: MongoDomainStore = defaultMongoDomainStore
) {
  const page = Math.max(1, Math.trunc(options.page ?? 1));
  const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 50)));
  const filter: Filter<CustomerDocument> = {};
  if (options.status === 'active') filter.is_active = 1;
  if (options.status === 'inactive') filter.is_active = 0;
  const search = options.search?.trim();
  if (search) {
    const regex = escapedSearch(search);
    filter.$or = [
      { full_name: regex }, { customer_code: regex }, { primary_mobile: regex }, { city: regex },
    ];
  }
  const collection = store.database().collection<CustomerDocument>('customers');
  const [total, rows] = await Promise.all([
    collection.countDocuments(filter),
    collection.find(filter).sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  const customers = await Promise.all(rows.map(async row => {
    const [orders, payments] = await Promise.all([
      store.database().collection<OrderDocument>('orders').find({ customer_id: row._id, is_deleted: 0 }).toArray(),
      store.database().collection<CustomerPaymentReadDocument>('customer_payments').find({ customer_id: row._id, is_reversed: 0 }).toArray(),
    ]);
    const billed = orders.filter(order => order.status !== 'CANCELLED').reduce((sum, order) => sum + order.agreed_total_paise, 0);
    const collected = payments.reduce((sum, payment) => sum + (payment.payment_kind === 'REFUND' ? -payment.amount_paise : payment.amount_paise), 0);
    return {
      ...toApiDocument(row),
      total_orders: orders.length,
      total_billed_paise: billed,
      total_collected_paise: collected,
      outstanding_paise: Math.max(0, billed - collected),
    };
  }));
  return { customers, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

export async function getCustomer(customerId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const customer = await store.database().collection<CustomerDocument>('customers').findOne({ _id: customerId });
  if (!customer) throw new MongoDomainError('Customer not found.', 404, 'not_found');
  const [orders, payments] = await Promise.all([
    store.database().collection<OrderDocument>('orders').find({ customer_id: customerId, is_deleted: 0 }).sort({ order_date: -1, created_at: -1 }).toArray(),
    store.database().collection<CustomerPaymentReadDocument>('customer_payments').find({ customer_id: customerId }).sort({ payment_date: -1, created_at: -1 }).toArray(),
  ]);
  const visiblePayments = payments.filter(payment => orders.some(order => order._id === payment.order_id));
  const activePayments = visiblePayments.filter(payment => payment.is_reversed === 0);
  const totalBilledPaise = orders.filter(order => order.status !== 'CANCELLED').reduce((sum, order) => sum + order.agreed_total_paise, 0);
  const totalCollectedPaise = activePayments.reduce((sum, payment) => sum + (payment.payment_kind === 'REFUND' ? -payment.amount_paise : payment.amount_paise), 0);
  const paymentsByOrder = new Map<string, number>();
  for (const payment of activePayments) {
    const signed = payment.payment_kind === 'REFUND' ? -payment.amount_paise : payment.amount_paise;
    paymentsByOrder.set(payment.order_id, (paymentsByOrder.get(payment.order_id) ?? 0) + signed);
  }
  return {
    customer: toApiDocument(customer),
    stats: {
      totalOrders: orders.length,
      totalBilledPaise,
      totalCollectedPaise,
      outstandingPaise: Math.max(0, totalBilledPaise - totalCollectedPaise),
    },
    orders: orders.map(order => {
      const received = paymentsByOrder.get(order._id) ?? 0;
      return { ...toApiDocument(order), received_paise: received, pending_paise: order.status === 'CANCELLED' ? 0 : Math.max(0, order.agreed_total_paise - received) };
    }),
    payments: visiblePayments.map(payment => toApiDocument(payment)),
  };
}

export async function createCustomer(
  input: unknown,
  adminId: string,
  store: MongoDomainStore = defaultMongoDomainStore
) {
  const body = customerInputSchema.parse(input);
  const primaryMobile = body.primaryMobile.replace(/\s+/g, '');
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const collection = store.database().collection<CustomerDocument>('customers');
      const duplicate = await collection.findOne({ primary_mobile: primaryMobile, is_active: 1 }, { session });
      if (duplicate) throw new MongoDomainError(`A customer with mobile ${primaryMobile} already exists (${duplicate.customer_code} - ${duplicate.full_name}).`, 409, 'duplicate');
      const id = newMongoId();
      const customerCode = await nextMongoSequentialCode(store, 'CUST', 'CUST', 4, session);
      const now = new Date().toISOString();
      const document: CustomerDocument = {
        _id: id, customer_code: customerCode, full_name: body.fullName, primary_mobile: primaryMobile,
        alternate_mobile: body.alternateMobile || null, email: body.email || null, address: body.address || null,
        city: body.city || null, notes: body.notes || null, is_active: 1, is_demo: 0, created_at: now, updated_at: now,
      };
      await collection.insertOne(document, { session });
      await writeMongoActivity(store, { adminId, action: 'CUSTOMER_CREATED', entityType: 'CUSTOMER', entityId: id, summary: `Created customer ${customerCode} (${body.fullName})` }, session);
      return { customer: toApiDocument(document) };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function updateCustomer(
  customerId: string,
  input: unknown,
  adminId: string,
  store: MongoDomainStore = defaultMongoDomainStore
) {
  const body = customerInputSchema.parse(input);
  const primaryMobile = body.primaryMobile.replace(/\s+/g, '');
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const collection = store.database().collection<CustomerDocument>('customers');
      const existing = await collection.findOne({ _id: customerId }, { session });
      if (!existing) throw new MongoDomainError('Customer not found.', 404, 'not_found');
      const duplicate = await collection.findOne({ primary_mobile: primaryMobile, is_active: 1, _id: { $ne: customerId } }, { session });
      if (duplicate) throw new MongoDomainError(`Another active customer (${duplicate.customer_code}) already uses mobile ${primaryMobile}.`, 409, 'duplicate');
      const updated: CustomerDocument = {
        ...existing,
        full_name: body.fullName,
        primary_mobile: primaryMobile,
        alternate_mobile: body.alternateMobile || null,
        email: body.email || null,
        address: body.address || null,
        city: body.city || null,
        notes: body.notes || null,
        updated_at: new Date().toISOString(),
      };
      await collection.replaceOne({ _id: customerId }, updated, { session });
      await writeMongoActivity(store, { adminId, action: 'CUSTOMER_UPDATED', entityType: 'CUSTOMER', entityId: customerId, summary: `Updated customer ${existing.customer_code} (${body.fullName})` }, session);
      return { customer: toApiDocument(updated) };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function setCustomerActive(
  customerId: string,
  isActive: boolean,
  adminId: string,
  store: MongoDomainStore = defaultMongoDomainStore
) {
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const collection = store.database().collection<CustomerDocument>('customers');
      const existing = await collection.findOne({ _id: customerId }, { session });
      if (!existing) throw new MongoDomainError('Customer not found.', 404, 'not_found');
      if (isActive) {
        const duplicate = await collection.findOne({ primary_mobile: existing.primary_mobile, is_active: 1, _id: { $ne: customerId } }, { session });
        if (duplicate) throw new MongoDomainError('Cannot reactivate: mobile number already used by another active customer.', 409, 'duplicate');
      }
      await collection.updateOne({ _id: customerId }, { $set: { is_active: isActive ? 1 : 0, updated_at: new Date().toISOString() } }, { session });
      await writeMongoActivity(store, { adminId, action: isActive ? 'CUSTOMER_ACTIVATED' : 'CUSTOMER_DEACTIVATED', entityType: 'CUSTOMER', entityId: customerId, summary: `${isActive ? 'Activated' : 'Deactivated'} customer ${existing.customer_code} (${existing.full_name})` }, session);
      return { ok: true, isActive };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}
