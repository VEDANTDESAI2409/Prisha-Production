import { z } from 'zod';
import type { ClientSession, Document, Filter } from 'mongodb';
import { defaultMongoDomainStore, escapedSearch, MongoDomainError, newMongoId, nextMongoOrderCode, nextMongoSequentialCode, normalizeDomainWriteError, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import type { CustomerDocument, OrderAttachmentDocument, OrderDocument, OrderItemDocument, OrderSource, OrderStatus, OrderStatusHistoryDocument } from './models';
import { todayIST } from '../../../utils/dates';

export const ORDER_TYPES = ['YOUTUBE_LIVE', 'PRODUCT', 'SERVICE', 'EVENT_PRODUCTION', 'CUSTOM'] as const;
export const ORDER_SOURCES = ['YOUTUBE_LIVE', 'WHATSAPP', 'PHONE_CALL', 'DIRECT', 'INSTAGRAM', 'OTHER'] as const;
export const ORDER_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
export const ORDER_STATUSES = ['NEW', 'CONFIRMED', 'MATERIAL_PENDING', 'ASSIGNED', 'IN_PROGRESS', 'READY', 'COMPLETED', 'DELIVERED', 'CANCELLED'] as const;

const orderItemSchema = z.object({
  itemName: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).optional().nullable(),
  variant: z.string().trim().max(100).optional().nullable(),
  quantity: z.coerce.number().positive(),
  unit: z.string().trim().min(1).max(30).default('pcs'),
  unitPricePaise: z.coerce.number().int().min(0),
});

const newCustomerSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  primaryMobile: z.string().trim().min(7).max(20),
  city: z.string().trim().max(80).optional().nullable(),
  address: z.string().trim().max(300).optional().nullable(),
});

export const orderInputSchema = z.object({
  customerId: z.string().trim().optional().nullable(),
  newCustomer: newCustomerSchema.optional(),
  orderType: z.enum(ORDER_TYPES),
  orderCategory: z.string().trim().max(80).optional().nullable(),
  orderSource: z.enum(ORDER_SOURCES),
  orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  priority: z.enum(ORDER_PRIORITIES).default('MEDIUM'),
  status: z.enum(ORDER_STATUSES).default('NEW'),
  title: z.string().trim().min(2).max(180),
  description: z.string().trim().max(2000).optional().nullable(),
  agreedTotalPaise: z.coerce.number().int().min(0),
  estimatedCostPaise: z.coerce.number().int().min(0).default(0),
  advanceReceivedPaise: z.coerce.number().int().min(0).optional(),
  advancePaymentMethod: z.string().trim().max(40).optional(),
  advancePaymentRef: z.string().trim().max(80).optional().nullable(),
  specialInstructions: z.string().trim().max(1500).optional().nullable(),
  internalNotes: z.string().trim().max(1500).optional().nullable(),
  ytLiveSessionName: z.string().trim().max(180).optional().nullable(),
  ytLiveSessionDate: z.string().trim().max(20).optional().nullable(),
  ytLiveOrderRef: z.string().trim().max(120).optional().nullable(),
  ytProductVariant: z.string().trim().max(120).optional().nullable(),
  ytCustomerConfirmed: z.boolean().optional(),
  ytDispatchDetails: z.string().trim().max(500).optional().nullable(),
  eventName: z.string().trim().max(180).optional().nullable(),
  eventDate: z.string().trim().max(20).optional().nullable(),
  eventVenue: z.string().trim().max(300).optional().nullable(),
  eventType: z.string().trim().max(100).optional().nullable(),
  setupRequirements: z.string().trim().max(1000).optional().nullable(),
  soundRequirements: z.string().trim().max(1000).optional().nullable(),
  lightingRequirements: z.string().trim().max(1000).optional().nullable(),
  stageDecorRequirements: z.string().trim().max(1000).optional().nullable(),
  crewRequirements: z.string().trim().max(1000).optional().nullable(),
  equipmentRequirements: z.string().trim().max(1000).optional().nullable(),
  items: z.array(orderItemSchema).optional(),
});

export type OrderInput = z.infer<typeof orderInputSchema>;

interface CustomerPaymentDocument extends Document {
  _id: string;
  payment_code: string;
  order_id: string;
  customer_id: string;
  payment_kind: 'ADVANCE' | 'PARTIAL' | 'FINAL' | 'REFUND';
  amount_paise: number;
  payment_date: string;
  payment_method: string;
  transaction_ref: string | null;
  idempotency_key: string | null;
  notes: string | null;
  is_reversed: number;
  reversed_reason: string | null;
  reversed_at: string | null;
  created_by_admin_id: string | null;
  created_at: string;
}

function makeOrderDocument(
  id: string,
  orderCode: string,
  customer: CustomerDocument,
  body: OrderInput,
  now: string,
  status: OrderStatus = body.status
): OrderDocument {
  return {
    _id: id,
    order_code: orderCode,
    customer_id: customer._id,
    customer_name_snapshot: customer.full_name,
    customer_mobile_snapshot: customer.primary_mobile,
    order_type: body.orderType,
    order_category: body.orderCategory || null,
    order_source: body.orderSource,
    order_date: body.orderDate,
    due_date: body.dueDate,
    priority: body.priority,
    status,
    title: body.title,
    description: body.description || null,
    agreed_total_paise: body.agreedTotalPaise,
    estimated_cost_paise: body.estimatedCostPaise,
    special_instructions: body.specialInstructions || null,
    internal_notes: body.internalNotes || null,
    cancel_reason: null,
    cancelled_at: null,
    yt_live_session_name: body.ytLiveSessionName || null,
    yt_live_session_date: body.ytLiveSessionDate || null,
    yt_live_order_ref: body.ytLiveOrderRef || null,
    yt_product_variant: body.ytProductVariant || null,
    yt_customer_confirmed: body.ytCustomerConfirmed ? 1 : 0,
    yt_dispatch_details: body.ytDispatchDetails || null,
    event_name: body.eventName || null,
    event_date: body.eventDate || null,
    event_venue: body.eventVenue || null,
    event_type: body.eventType || null,
    setup_requirements: body.setupRequirements || null,
    sound_requirements: body.soundRequirements || null,
    lighting_requirements: body.lightingRequirements || null,
    stage_decor_requirements: body.stageDecorRequirements || null,
    crew_requirements: body.crewRequirements || null,
    equipment_requirements: body.equipmentRequirements || null,
    is_demo: 0,
    is_deleted: 0,
    created_at: now,
    updated_at: now,
  };
}

function makeItems(orderId: string, body: OrderInput, now: string): OrderItemDocument[] {
  const items = body.items && body.items.length > 0 ? body.items : [{
    itemName: body.title,
    description: body.description || null,
    variant: body.ytProductVariant || null,
    quantity: 1,
    unit: body.orderType === 'EVENT_PRODUCTION' ? 'event' : body.orderType === 'SERVICE' ? 'service' : 'pcs',
    unitPricePaise: body.agreedTotalPaise,
  }];
  return items.map((item, index) => ({
    _id: newMongoId(), order_id: orderId, item_name: item.itemName,
    description: item.description || null, variant: item.variant || null,
    quantity: item.quantity, unit: item.unit, unit_price_paise: item.unitPricePaise,
    line_total_paise: Math.round(item.quantity * item.unitPricePaise), sort_order: index, created_at: now,
  }));
}

export interface OrderListOptions {
  search?: string;
  status?: OrderStatus;
  orderType?: OrderInput['orderType'];
  orderSource?: OrderSource;
  customerId?: string;
  priority?: OrderInput['priority'];
  startDate?: string;
  endDate?: string;
  overdueOnly?: boolean;
  sortBy?: 'created_at' | 'order_date' | 'due_date' | 'agreed_total_paise' | 'order_code' | 'status';
  sortDir?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export async function listOrders(options: OrderListOptions = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const page = Math.max(1, Math.trunc(options.page ?? 1));
  const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 25)));
  const filter: Filter<OrderDocument> = { is_deleted: 0 };
  if (options.status) filter.status = options.status;
  if (options.orderType) filter.order_type = options.orderType;
  if (options.orderSource) filter.order_source = options.orderSource;
  if (options.customerId) filter.customer_id = options.customerId;
  if (options.priority) filter.priority = options.priority;
  if (options.startDate && options.endDate) filter.order_date = { $gte: options.startDate, $lte: options.endDate };
  if (options.overdueOnly) filter.due_date = { $lt: todayIST() };
  if (options.search?.trim()) {
    const search = escapedSearch(options.search.trim());
    filter.$or = [
      { order_code: search }, { title: search }, { customer_name_snapshot: search },
      { customer_mobile_snapshot: search }, { yt_live_order_ref: search }, { event_name: search },
    ];
  }
  if (options.overdueOnly) filter.status = { $nin: ['COMPLETED', 'DELIVERED', 'CANCELLED'] };
  const ordersCollection = store.database().collection<OrderDocument>('orders');
  const [total, rows] = await Promise.all([
    ordersCollection.countDocuments(filter),
    ordersCollection.find(filter)
      .sort({ [options.sortBy ?? 'created_at']: options.sortDir === 'asc' ? 1 : -1 })
      .skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  const payments = store.database().collection<CustomerPaymentDocument>('customer_payments');
  const today = todayIST();
  const orders = await Promise.all(rows.map(async order => {
    const receivedPayments = await payments.find({ order_id: order._id, is_reversed: 0 }).toArray();
    const received = receivedPayments.reduce((sum, payment) => sum + (payment.payment_kind === 'REFUND' ? -payment.amount_paise : payment.amount_paise), 0);
    const isOverdue = order.due_date < today && !['COMPLETED', 'DELIVERED', 'CANCELLED'].includes(order.status);
    return { ...toApiDocument(order), received_paise: received, pending_paise: order.status === 'CANCELLED' ? 0 : Math.max(0, order.agreed_total_paise - received), is_overdue: isOverdue };
  }));
  return { orders, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

export async function createOrder(input: unknown, adminId: string, ipAddress?: string | null, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = orderInputSchema.parse(input);
  if (!body.customerId && !body.newCustomer) throw new MongoDomainError('Select an existing customer or provide new customer details.', 400);
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const customers = store.database().collection<CustomerDocument>('customers');
      let customer: CustomerDocument | null = null;
      if (body.newCustomer) {
        const mobile = body.newCustomer.primaryMobile.replace(/\s+/g, '');
        customer = await customers.findOne({ primary_mobile: mobile, is_active: 1 }, { session });
        if (!customer) {
          const customerId = newMongoId();
          const customerCode = await nextMongoSequentialCode(store, 'CUST', 'CUST', 4, session);
          const now = new Date().toISOString();
          customer = {
            _id: customerId, customer_code: customerCode, full_name: body.newCustomer.fullName,
            primary_mobile: mobile, alternate_mobile: null, email: null, address: body.newCustomer.address || null,
            city: body.newCustomer.city || null, notes: null, is_active: 1, is_demo: 0, created_at: now, updated_at: now,
          };
          await customers.insertOne(customer, { session });
        }
      } else {
        customer = await customers.findOne({ _id: body.customerId || '' }, { session });
      }
      if (!customer) throw new MongoDomainError('Selected customer not found.', 404, 'not_found');
      const now = new Date().toISOString();
      const id = newMongoId();
      const code = await nextMongoOrderCode(store, session);
      const order = makeOrderDocument(id, code, customer, body, now);
      await store.database().collection<OrderDocument>('orders').insertOne(order, { session });
      const items = makeItems(id, body, now);
      await store.database().collection<OrderItemDocument>('order_items').insertMany(items, { session });
      await store.database().collection<OrderStatusHistoryDocument>('order_status_history').insertOne({
        _id: newMongoId(), order_id: id, from_status: null, to_status: body.status,
        note: 'Order created', changed_by_admin_id: adminId, created_at: now,
      }, { session });
      if ((body.advanceReceivedPaise ?? 0) > 0) {
        const paymentCode = await nextMongoSequentialCode(store, 'CPAY', 'CPAY', 4, session);
        await store.database().collection<CustomerPaymentDocument>('customer_payments').insertOne({
          _id: newMongoId(), payment_code: paymentCode, order_id: id, customer_id: customer._id,
          payment_kind: 'ADVANCE', amount_paise: body.advanceReceivedPaise!, payment_date: body.orderDate,
          payment_method: body.advancePaymentMethod || 'Cash', transaction_ref: body.advancePaymentRef || null,
          idempotency_key: null, notes: 'Initial advance received on order creation', is_reversed: 0,
          reversed_reason: null, reversed_at: null, created_by_admin_id: adminId, created_at: now,
        }, { session });
      }
      await writeMongoActivity(store, { adminId, action: 'ORDER_CREATED', entityType: 'ORDER', entityId: id, summary: `Created ${body.orderType} order ${code}: ${body.title} for ${customer.full_name}`, ipAddress }, session);
      return { order: toApiDocument(order), items: items.map(toApiDocument) };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function getOrder(orderId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: orderId, is_deleted: 0 });
  if (!order) throw new MongoDomainError('Order not found.', 404, 'not_found');
  const [customer, items, statusHistory, attachments] = await Promise.all([
    store.database().collection<CustomerDocument>('customers').findOne({ _id: order.customer_id }),
    store.database().collection<OrderItemDocument>('order_items').find({ order_id: orderId }).sort({ sort_order: 1 }).toArray(),
    store.database().collection<OrderStatusHistoryDocument>('order_status_history').find({ order_id: orderId }).sort({ created_at: -1 }).toArray(),
    store.database().collection<OrderAttachmentDocument>('order_attachments').find({ order_id: orderId }).sort({ created_at: -1 }).toArray(),
  ]);
  return { order: toApiDocument(order), customer: customer ? toApiDocument(customer) : null, items: items.map(toApiDocument), statusHistory: statusHistory.map(toApiDocument), attachments: attachments.map(toApiDocument) };
}

export async function updateOrder(orderId: string, input: unknown, adminId: string, ipAddress?: string | null, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = orderInputSchema.parse(input);
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const orders = store.database().collection<OrderDocument>('orders');
      const existing = await orders.findOne({ _id: orderId, is_deleted: 0 }, { session });
      if (!existing) throw new MongoDomainError('Order not found.', 404, 'not_found');
      const customerId = body.customerId || existing.customer_id;
      const customer = await store.database().collection<CustomerDocument>('customers').findOne({ _id: customerId }, { session });
      if (!customer) throw new MongoDomainError('Customer not found.', 404, 'not_found');
      const updated = makeOrderDocument(orderId, existing.order_code, customer, body, existing.created_at, body.status);
      updated.cancel_reason = existing.cancel_reason;
      updated.cancelled_at = existing.cancelled_at;
      updated.is_demo = existing.is_demo;
      updated.updated_at = new Date().toISOString();
      await orders.replaceOne({ _id: orderId }, updated, { session });
      if (body.items && body.items.length > 0) {
        const items = store.database().collection<OrderItemDocument>('order_items');
        await items.deleteMany({ order_id: orderId }, { session });
        await items.insertMany(makeItems(orderId, body, updated.updated_at), { session });
      }
      if (body.status !== existing.status) {
        await store.database().collection<OrderStatusHistoryDocument>('order_status_history').insertOne({
          _id: newMongoId(), order_id: orderId, from_status: existing.status, to_status: body.status,
          note: 'Status updated during order edit', changed_by_admin_id: adminId, created_at: updated.updated_at,
        }, { session });
      }
      await writeMongoActivity(store, { adminId, action: 'ORDER_UPDATED', entityType: 'ORDER', entityId: orderId, summary: `Updated order ${existing.order_code}`, ipAddress }, session);
      return { order: toApiDocument(updated) };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function changeOrderStatus(orderId: string, input: unknown, adminId: string, ipAddress?: string | null, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = z.object({ status: z.enum(ORDER_STATUSES), note: z.string().trim().max(500).optional(), cancelReason: z.string().trim().max(500).optional() }).parse(input);
  if (body.status === 'CANCELLED' && !body.cancelReason && !body.note) throw new MongoDomainError('Please provide a cancellation reason.');
  return runDomainTransaction(store, async (session: ClientSession) => {
    const orders = store.database().collection<OrderDocument>('orders');
    const existing = await orders.findOne({ _id: orderId, is_deleted: 0 }, { session });
    if (!existing) throw new MongoDomainError('Order not found.', 404, 'not_found');
    const now = new Date().toISOString();
    const updated: OrderDocument = {
      ...existing,
      status: body.status,
      cancel_reason: body.status === 'CANCELLED' ? body.cancelReason || body.note || null : existing.cancel_reason,
      cancelled_at: body.status === 'CANCELLED' ? now : existing.cancelled_at,
      updated_at: now,
    };
    await orders.replaceOne({ _id: orderId }, updated, { session });
    await store.database().collection<OrderStatusHistoryDocument>('order_status_history').insertOne({
      _id: newMongoId(), order_id: orderId, from_status: existing.status, to_status: body.status,
      note: body.cancelReason || body.note || null, changed_by_admin_id: adminId, created_at: now,
    }, { session });
    await writeMongoActivity(store, { adminId, action: body.status === 'CANCELLED' ? 'ORDER_CANCELLED' : 'ORDER_STATUS_CHANGED', entityType: 'ORDER', entityId: orderId, summary: `${existing.order_code} moved from ${existing.status} to ${body.status}${body.cancelReason ? ` (${body.cancelReason})` : ''}`, ipAddress }, session);
    return { order: toApiDocument(updated) };
  });
}

export async function duplicateOrder(orderId: string, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  return runDomainTransaction(store, async (session: ClientSession) => {
    const source = await store.database().collection<OrderDocument>('orders').findOne({ _id: orderId, is_deleted: 0 }, { session });
    if (!source) throw new MongoDomainError('Order not found.', 404, 'not_found');
    const sourceItems = await store.database().collection<OrderItemDocument>('order_items').find({ order_id: orderId }).sort({ sort_order: 1 }).toArray();
    const now = new Date().toISOString();
    const today = todayIST();
    const id = newMongoId();
    const code = await nextMongoOrderCode(store, session);
    const copy: OrderDocument = {
      ...source, _id: id, order_code: code, order_date: today,
      due_date: source.due_date >= today ? source.due_date : today,
      status: 'NEW', title: `${source.title} (Copy)`, yt_live_order_ref: null,
      yt_customer_confirmed: 0, is_deleted: 0, created_at: now, updated_at: now,
    };
    await store.database().collection<OrderDocument>('orders').insertOne(copy, { session });
    const items = sourceItems.map(item => ({ ...item, _id: newMongoId(), order_id: id, created_at: now }));
    if (items.length > 0) await store.database().collection<OrderItemDocument>('order_items').insertMany(items, { session });
    await store.database().collection<OrderStatusHistoryDocument>('order_status_history').insertOne({ _id: newMongoId(), order_id: id, from_status: null, to_status: 'NEW', note: `Duplicated from ${source.order_code}`, changed_by_admin_id: adminId, created_at: now }, { session });
    await writeMongoActivity(store, { adminId, action: 'ORDER_DUPLICATED', entityType: 'ORDER', entityId: id, summary: `Duplicated ${source.order_code} into ${code}` }, session);
    return { order: toApiDocument(copy), items: items.map(toApiDocument) };
  });
}

export async function createOrderAttachment(
  orderId: string,
  input: {
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    storagePath: string;
    gridfsFileId?: string | null;
    sha256?: string | null;
    note?: string | null;
  },
  adminId: string,
  store: MongoDomainStore = defaultMongoDomainStore
) {
  const body = z.object({
    fileName: z.string().min(1),
    mimeType: z.string().min(1),
    sizeBytes: z.number().int().nonnegative(),
    storagePath: z.string().min(1),
    gridfsFileId: z.string().min(1).nullable().optional(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  }).parse(input);
  return runDomainTransaction(store, async (session: ClientSession) => {
    const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: orderId, is_deleted: 0 }, { session });
    if (!order) throw new MongoDomainError('Order not found.', 404, 'not_found');
    const attachment: OrderAttachmentDocument = {
      _id: newMongoId(),
      order_id: orderId,
      file_name: body.fileName,
      mime_type: body.mimeType,
      size_bytes: body.sizeBytes,
      storage_path: body.storagePath,
      gridfs_file_id: body.gridfsFileId ?? null,
      sha256: body.sha256 ?? null,
      note: body.note ?? null,
      uploaded_by_admin_id: adminId,
      created_at: new Date().toISOString(),
    };
    await store.database().collection<OrderAttachmentDocument>('order_attachments').insertOne(attachment, { session });
    await writeMongoActivity(store, { adminId, action: 'ATTACHMENT_UPLOADED', entityType: 'ORDER', entityId: orderId, summary: `Uploaded ${body.fileName} to ${order.order_code}` }, session);
    return { attachment: toApiDocument(attachment) };
  });
}

export async function deleteOrderAttachment(orderId: string, attachmentId: string, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  return runDomainTransaction(store, async (session: ClientSession) => {
    const attachments = store.database().collection<OrderAttachmentDocument>('order_attachments');
    const attachment = await attachments.findOne({ _id: attachmentId, order_id: orderId }, { session });
    if (!attachment) throw new MongoDomainError('Attachment not found.', 404, 'not_found');
    await attachments.deleteOne({ _id: attachmentId, order_id: orderId }, { session });
    await writeMongoActivity(store, { adminId, action: 'ATTACHMENT_DELETED', entityType: 'ORDER', entityId: orderId, summary: `Removed attachment ${attachment.file_name} from order` }, session);
    return { ok: true, attachment: toApiDocument(attachment), physicalFileChanged: false };
  });
}
