import { z } from 'zod';
import type { Document } from 'mongodb';
import type { NotificationSeverity, NotificationDocument, ScheduledReminderDocument, OrderDocument, MaterialDocument, KarigarDocument } from './models';
import { defaultMongoDomainStore, MongoDomainError, newMongoId, type MongoDomainStore } from './common';
import { createMongoNotification } from './notifications';
import { addDaysIST, nowISO, todayIST } from '../../../utils/dates';

const reminderSchema = z.object({ reminderKey: z.string().trim().min(1).max(250), type: z.string().min(1).max(80), title: z.string().min(1).max(180), message: z.string().min(1).max(2000), severity: z.enum(['INFO', 'WARNING', 'DANGER', 'SUCCESS']).default('INFO'), entityType: z.string().nullable().optional(), entityId: z.string().nullable().optional(), scheduledFor: z.string().datetime(), push: z.boolean().default(false), maxAttempts: z.number().int().min(1).max(20).default(6) });

export async function scheduleMongoReminder(input: unknown, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = reminderSchema.parse(input);
  const reminder: ScheduledReminderDocument = { _id: newMongoId(), reminder_key: body.reminderKey, type: body.type, title: body.title, message: body.message, severity: body.severity, entity_type: body.entityType ?? null, entity_id: body.entityId ?? null, scheduled_for: body.scheduledFor, status: 'SCHEDULED', push: body.push, attempts: 0, max_attempts: body.maxAttempts, lease_owner: null, lease_until: null, last_error: null, notification_id: null, created_at: nowISO(), updated_at: nowISO() };
  try { await store.database().collection<ScheduledReminderDocument>('scheduled_reminders').insertOne(reminder); }
  catch (error) { if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) return { reminder: null, deduplicated: true }; throw error; }
  return { reminder, deduplicated: false };
}

export async function cancelMongoReminder(id: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const result = await store.database().collection<ScheduledReminderDocument>('scheduled_reminders').updateOne({ _id: id, status: { $in: ['SCHEDULED', 'PROCESSING'] } }, { $set: { status: 'CANCELLED', lease_owner: null, lease_until: null, updated_at: nowISO() } });
  if (!result.matchedCount) throw new MongoDomainError('Reminder not found or already completed.', 404, 'not_found');
  return { ok: true };
}

export async function claimDueMongoReminder(workerId: string, now = new Date(), leaseMs = 60_000, store: MongoDomainStore = defaultMongoDomainStore) {
  const nowIso = now.toISOString();
  return store.database().collection<ScheduledReminderDocument>('scheduled_reminders').findOneAndUpdate({ scheduled_for: { $lte: nowIso }, $or: [{ status: 'SCHEDULED' }, { status: 'PROCESSING', lease_until: { $lte: nowIso } }] }, { $set: { status: 'PROCESSING', lease_owner: workerId, lease_until: new Date(now.getTime() + leaseMs).toISOString(), updated_at: nowIso } }, { sort: { scheduled_for: 1, created_at: 1 }, returnDocument: 'after' });
}

export async function completeClaimedMongoReminder(reminderId: string, workerId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const reminders = store.database().collection<ScheduledReminderDocument>('scheduled_reminders');
  const reminder = await reminders.findOne({ _id: reminderId, status: 'PROCESSING', lease_owner: workerId });
  if (!reminder) throw new MongoDomainError('Reminder lease is no longer owned by this worker.', 409, 'conflict');
  // Notification persistence and remote delivery queueing finish before the reminder is acknowledged.
  const result = await createMongoNotification({ type: reminder.type, title: reminder.title, message: reminder.message, severity: reminder.severity, entityType: reminder.entity_type, entityId: reminder.entity_id, dedupeKey: reminder.reminder_key, push: reminder.push }, store);
  const notificationId = result.notification.id;
  const changed = await reminders.updateOne({ _id: reminderId, status: 'PROCESSING', lease_owner: workerId }, { $set: { status: 'COMPLETED', notification_id: notificationId, last_error: null, lease_owner: null, lease_until: null, updated_at: nowISO() } });
  if (changed.modifiedCount !== 1) throw new MongoDomainError('Reminder lease was lost during completion.', 409, 'conflict');
  return { notificationId };
}

export async function failClaimedMongoReminder(reminderId: string, workerId: string, error: unknown, retryDelayMs = 60_000, store: MongoDomainStore = defaultMongoDomainStore) {
  const collection = store.database().collection<ScheduledReminderDocument>('scheduled_reminders');
  const current = await collection.findOne({ _id: reminderId, status: 'PROCESSING', lease_owner: workerId });
  if (!current) return { accepted: false };
  const attempts = current.attempts + 1;
  const retry = attempts < current.max_attempts;
  const now = new Date();
  const message = error instanceof Error ? error.message.slice(0, 500) : 'Reminder processing failed.';
  const result = await collection.updateOne({ _id: reminderId, status: 'PROCESSING', lease_owner: workerId }, { $set: { status: retry ? 'SCHEDULED' : 'FAILED', scheduled_for: retry ? new Date(now.getTime() + Math.max(1000, retryDelayMs)).toISOString() : current.scheduled_for, attempts, last_error: message, lease_owner: null, lease_until: null, updated_at: now.toISOString() } });
  return { accepted: result.modifiedCount === 1, retryScheduled: retry };
}

export async function processNextMongoReminder(workerId: string, now = new Date(), store: MongoDomainStore = defaultMongoDomainStore) {
  const reminder = await claimDueMongoReminder(workerId, now, 60_000, store);
  if (!reminder) return { claimed: false };
  try { const result = await completeClaimedMongoReminder(reminder._id, workerId, store); return { claimed: true, completed: true, ...result }; }
  catch (error) { const result = await failClaimedMongoReminder(reminder._id, workerId, error, Math.min(3_600_000, 2 ** (reminder.attempts + 1) * 1000), store); return { claimed: true, completed: false, ...result }; }
}

interface ReminderDraft { key: string; type: string; title: string; message: string; severity: NotificationSeverity; entityType: string; entityId: string }

export async function generateMongoOperationalReminders(store: MongoDomainStore = defaultMongoDomainStore) {
  const settings = await store.database().collection<Document & { _id: string; notification_prefs_json: string }>('business_settings').findOne({ _id: '1' });
  let prefs: Record<string, boolean> = {};
  try { if (settings) { const parsed = z.record(z.string(), z.boolean()).safeParse(JSON.parse(settings.notification_prefs_json)); if (parsed.success) prefs = parsed.data; } } catch { prefs = {}; }
  const today = todayIST(); const twoDaysOut = addDaysIST(today, 2); const drafts: ReminderDraft[] = [];
  const orders = store.database().collection<OrderDocument>('orders');
  const active = await orders.aggregate<Pick<OrderDocument, '_id' | 'order_code' | 'title' | 'order_type' | 'due_date' | 'event_date' | 'status' | 'customer_name_snapshot'>>([
    { $match: { is_deleted: 0, status: { $nin: ['COMPLETED', 'DELIVERED', 'CANCELLED'] }, $or: [{ due_date: { $lte: twoDaysOut } }, { order_type: 'EVENT_PRODUCTION', event_date: { $gte: today, $lte: twoDaysOut } }] } },
    { $project: { _id: 1, order_code: 1, title: 1, order_type: 1, due_date: 1, event_date: 1, status: 1, customer_name_snapshot: 1 } },
  ]).toArray();
  for (const order of active) {
    if (prefs.reminderTwoDaysBefore !== false && order.due_date === twoDaysOut) drafts.push({ key: `order_2d_${order._id}_${order.due_date}`, type: 'REMINDER_2_DAYS', title: `2 Days Left: ${order.order_code}`, message: `${order.title} for ${order.customer_name_snapshot} is due on ${order.due_date}.`, severity: 'WARNING', entityType: 'ORDER', entityId: order._id });
    if (prefs.reminderOnDeadlineDay !== false && order.due_date === today) drafts.push({ key: `order_0d_${order._id}_${order.due_date}`, type: 'DEADLINE_TODAY', title: `Deadline Today: ${order.order_code}`, message: `${order.title} for ${order.customer_name_snapshot} is due today (${today}).`, severity: 'WARNING', entityType: 'ORDER', entityId: order._id });
    if (prefs.overdueOrderAlerts !== false && order.due_date < today) drafts.push({ key: `order_overdue_${order._id}_${today}`, type: 'OVERDUE_ORDER', title: `Overdue Order: ${order.order_code}`, message: `${order.title} (${order.customer_name_snapshot}) passed due date ${order.due_date}. Current status: ${order.status}.`, severity: 'DANGER', entityType: 'ORDER', entityId: order._id });
    if (prefs.upcomingEventAlerts !== false && order.order_type === 'EVENT_PRODUCTION' && order.event_date && order.event_date >= today && order.event_date <= twoDaysOut) drafts.push({ key: `event_upcoming_${order._id}_${order.event_date}`, type: 'UPCOMING_EVENT', title: `Upcoming Event: ${order.order_code}`, message: `${order.title} event is scheduled on ${order.event_date}. Verify crew & equipment dispatch.`, severity: 'INFO', entityType: 'ORDER', entityId: order._id });
  }
  if (prefs.lowStockAlerts !== false) {
    const materials = await store.database().collection<MaterialDocument>('materials').find({ is_active: 1, $expr: { $lte: ['$available_qty', '$min_stock_level'] } }).toArray();
    for (const material of materials) drafts.push({ key: `low_stock_${material._id}_${today}`, type: 'LOW_INVENTORY', title: `Low Stock: ${material.name}`, message: `${material.material_code} (${material.name}) has ${material.available_qty} ${material.unit} left (minimum threshold: ${material.min_stock_level} ${material.unit}).`, severity: material.available_qty === 0 ? 'DANGER' : 'WARNING', entityType: 'MATERIAL', entityId: material._id });
  }
  if (prefs.pendingCustomerPaymentAlerts !== false) {
    const rows = await orders.aggregate<{ _id: string; order_code: string; customer_name_snapshot: string; pending_paise: number }>([
      { $match: { is_deleted: 0, status: { $in: ['COMPLETED', 'DELIVERED'] } } },
      { $lookup: { from: 'customer_payments', let: { orderId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$order_id', '$$orderId'] }, { $eq: ['$is_reversed', 0] }] } } }, { $project: { amount_paise: { $multiply: ['$amount_paise', { $cond: [{ $eq: ['$payment_kind', 'REFUND'] }, -1, 1] }] } } }, { $group: { _id: null, received: { $sum: '$amount_paise' } } }], as: 'payments' } },
      { $set: { received: { $ifNull: [{ $first: '$payments.received' }, 0] } } },
      { $project: { order_code: 1, customer_name_snapshot: 1, pending_paise: { $subtract: ['$agreed_total_paise', '$received'] } } },
      { $match: { pending_paise: { $gt: 0 } } },
    ]).toArray();
    for (const row of rows) drafts.push({ key: `cust_pending_${row._id}_${today}`, type: 'PENDING_CUSTOMER_PAYMENT', title: `Payment Due: ${row.order_code}`, message: `${row.customer_name_snapshot} has ${row.pending_paise} paise pending on completed/delivered order ${row.order_code}.`, severity: 'WARNING', entityType: 'ORDER', entityId: row._id });
  }
  if (prefs.pendingSalaryAlerts !== false) {
    const karigars = await store.database().collection<KarigarDocument>('karigars').aggregate<{ _id: string; full_name: string; pending: number }>([
      { $match: { is_active: 1 } },
      { $lookup: { from: 'attendance', let: { karigarId: '$_id' }, pipeline: [{ $match: { $expr: { $eq: ['$karigar_id', '$$karigarId'] } } }, { $group: { _id: null, earned: { $sum: '$earned_paise' } } }], as: 'attendance_summary' } },
      { $lookup: { from: 'karigar_assignments', let: { karigarId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$karigar_id', '$$karigarId'] }, { $ne: ['$work_status', 'CANCELLED'] }, { $in: ['$payment_type', ['FIXED_PER_ORDER', 'CUSTOM']] }] } } }, { $group: { _id: null, earned: { $sum: '$agreed_rate_paise' } } }], as: 'assignment_summary' } },
      { $lookup: { from: 'karigar_payments', let: { karigarId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$karigar_id', '$$karigarId'] }, { $eq: ['$is_reversed', 0] }] } } }, { $group: { _id: null, paid: { $sum: '$amount_paise' } } }], as: 'payment_summary' } },
      { $set: { attendance_earned: { $ifNull: [{ $first: '$attendance_summary.earned' }, 0] }, assignment_earned: { $ifNull: [{ $first: '$assignment_summary.earned' }, 0] }, paid: { $ifNull: [{ $first: '$payment_summary.paid' }, 0] } } },
      { $set: { pending: { $subtract: [{ $add: ['$attendance_earned', '$assignment_earned'] }, '$paid'] } } }, { $match: { pending: { $gt: 0 } } },
      { $project: { _id: 1, full_name: 1, pending: 1 } },
    ]).toArray();
    for (const karigar of karigars) {
      drafts.push({ key: `karigar_pending_${karigar._id}_${today}`, type: 'PENDING_KARIGAR_SALARY', title: `Salary Pending: ${karigar.full_name}`, message: `${karigar.full_name} has ${karigar.pending} paise pending payout balance.`, severity: 'INFO', entityType: 'KARIGAR', entityId: karigar._id });
    }
  }
  let created = 0;
  for (const draft of drafts) {
    const result = await scheduleMongoReminder({ reminderKey: draft.key, type: draft.type, title: draft.title, message: draft.message, severity: draft.severity, entityType: draft.entityType, entityId: draft.entityId, scheduledFor: new Date().toISOString(), push: prefs.pushEnabled === true }, store);
    if (!result.deduplicated) created += 1;
  }
  return { created, checkedAt: nowISO() };
}
