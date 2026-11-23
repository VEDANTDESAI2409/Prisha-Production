import { z } from 'zod';
import type { ClientSession } from 'mongodb';
import { defaultMongoDomainStore, MongoDomainError, newMongoId, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import type { CalendarEventDocument, OrderDocument, WorkTaskDocument, KarigarAssignmentDocument, KarigarDocument } from './models';
import { todayIST } from '../../../utils/dates';
import { acquireScheduleLocks, assertScheduleRange, ensureScheduleLockDocuments, findMongoScheduleConflicts, mongoScheduleConflictMessage } from './schedule';

export const calendarEventSchema = z.object({
  title: z.string().trim().min(2).max(180),
  eventType: z.enum(['CUSTOM_SCHEDULE', 'SITE_VISIT', 'MEETING', 'MAINTENANCE', 'REMINDER']),
  startDatetime: z.string().min(10).max(40), endDatetime: z.string().max(40).optional().nullable(),
  orderId: z.string().optional().nullable(), karigarId: z.string().optional().nullable(),
  location: z.string().trim().max(240).optional().nullable(), notes: z.string().trim().max(1000).optional().nullable(),
  allowConflict: z.boolean().optional(),
});

export type CalendarEventInput = z.infer<typeof calendarEventSchema>;

export async function createCalendarEvent(input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = calendarEventSchema.parse(input);
  const endDatetime = body.endDatetime?.trim() || body.startDatetime;
  assertScheduleRange(body.startDatetime, endDatetime);
  await ensureScheduleLockDocuments(store, [body.karigarId]);
  return runDomainTransaction(store, async (session: ClientSession) => {
    if (body.orderId && !await store.database().collection<OrderDocument>('orders').findOne({ _id: body.orderId }, { session })) throw new MongoDomainError('Order not found.', 404, 'not_found');
    if (body.karigarId && !await store.database().collection<KarigarDocument>('karigars').findOne({ _id: body.karigarId, is_active: 1 }, { session })) throw new MongoDomainError('Karigar not found or inactive.', 404, 'not_found');
    let conflicts: Awaited<ReturnType<typeof findMongoScheduleConflicts>> = [];
    if (body.karigarId) {
      await acquireScheduleLocks(store, [body.karigarId], session);
      conflicts = await findMongoScheduleConflicts(store, { karigarId: body.karigarId, startDatetime: body.startDatetime, endDatetime }, session);
      if (conflicts.length && !body.allowConflict) throw Object.assign(new MongoDomainError(mongoScheduleConflictMessage(conflicts), 409, 'conflict'), { conflicts });
    }
    const now = new Date().toISOString();
    const event: CalendarEventDocument = {
      _id: newMongoId(), title: body.title, event_type: body.eventType,
      start_datetime: body.startDatetime, end_datetime: endDatetime,
      order_id: body.orderId || null, karigar_id: body.karigarId || null,
      location: body.location || null, notes: body.notes || null, created_by_admin_id: adminId,
      created_at: now, updated_at: now,
    };
    await store.database().collection<CalendarEventDocument>('calendar_events').insertOne(event, { session });
    await writeMongoActivity(store, { adminId, action: 'CALENDAR_EVENT_CREATED', entityType: 'CALENDAR', entityId: event._id, summary: `Scheduled "${event.title}" on ${event.start_datetime}` }, session);
    return { event: toApiDocument(event), conflictWarning: conflicts.length ? mongoScheduleConflictMessage(conflicts) : null };
  });
}

export async function updateCalendarEvent(eventId: string, input: unknown, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = calendarEventSchema.parse(input);
  const endDatetime = body.endDatetime?.trim() || body.startDatetime;
  assertScheduleRange(body.startDatetime, endDatetime);
  const previous = await store.database().collection<CalendarEventDocument>('calendar_events').findOne({ _id: eventId });
  await ensureScheduleLockDocuments(store, [previous?.karigar_id, body.karigarId]);
  return runDomainTransaction(store, async (session: ClientSession) => {
    const events = store.database().collection<CalendarEventDocument>('calendar_events');
    const existing = await events.findOne({ _id: eventId }, { session });
    if (!existing) throw new MongoDomainError('Calendar event not found.', 404, 'not_found');
    if (body.orderId && !await store.database().collection<OrderDocument>('orders').findOne({ _id: body.orderId }, { session })) throw new MongoDomainError('Order not found.', 404, 'not_found');
    if (body.karigarId && !await store.database().collection<KarigarDocument>('karigars').findOne({ _id: body.karigarId, is_active: 1 }, { session })) throw new MongoDomainError('Karigar not found or inactive.', 404, 'not_found');
    await acquireScheduleLocks(store, [existing.karigar_id, body.karigarId], session);
    let conflicts: Awaited<ReturnType<typeof findMongoScheduleConflicts>> = [];
    if (body.karigarId) {
      conflicts = await findMongoScheduleConflicts(store, { karigarId: body.karigarId, startDatetime: body.startDatetime, endDatetime, excludeCalendarEventId: eventId }, session);
      if (conflicts.length && !body.allowConflict) throw Object.assign(new MongoDomainError(mongoScheduleConflictMessage(conflicts), 409, 'conflict'), { conflicts });
    }
    const updated: CalendarEventDocument = {
      ...existing, title: body.title, event_type: body.eventType, start_datetime: body.startDatetime,
      end_datetime: endDatetime, order_id: body.orderId || null, karigar_id: body.karigarId || null,
      location: body.location || null, notes: body.notes || null, updated_at: new Date().toISOString(),
    };
    await events.replaceOne({ _id: eventId }, updated, { session });
    return { event: toApiDocument(updated), conflictWarning: conflicts.length ? mongoScheduleConflictMessage(conflicts) : null };
  });
}

export async function deleteCalendarEvent(eventId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const previous = await store.database().collection<CalendarEventDocument>('calendar_events').findOne({ _id: eventId });
  await ensureScheduleLockDocuments(store, [previous?.karigar_id]);
  return runDomainTransaction(store, async (session: ClientSession) => {
    const events = store.database().collection<CalendarEventDocument>('calendar_events');
    const event = await events.findOne({ _id: eventId }, { session });
    if (!event) return { ok: true };
    await acquireScheduleLocks(store, [event.karigar_id], session);
    await events.deleteOne({ _id: eventId }, { session });
    return { ok: true };
  });
}

export async function getCalendarEvent(eventId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const event = await store.database().collection<CalendarEventDocument>('calendar_events').findOne({ _id: eventId });
  if (!event) throw new MongoDomainError('Calendar event not found.', 404, 'not_found');
  const [order, karigar] = await Promise.all([
    event.order_id ? store.database().collection<OrderDocument>('orders').findOne({ _id: event.order_id }) : Promise.resolve(null),
    event.karigar_id ? store.database().collection<KarigarDocument>('karigars').findOne({ _id: event.karigar_id }) : Promise.resolve(null),
  ]);
  return { event: toApiDocument(event), order: order ? toApiDocument(order) : null, karigar: karigar ? toApiDocument(karigar) : null };
}

export interface CalendarItem {
  id: string;
  sourceType: 'ORDER_DUE' | 'EVENT_DATE' | 'TASK_DEADLINE' | 'KARIGAR_ASSIGNMENT' | 'SCHEDULE';
  title: string;
  date: string;
  startDatetime: string;
  endDatetime: string;
  status: string;
  orderType?: string;
  orderId?: string;
  orderCode?: string;
  karigarId?: string;
  karigarName?: string;
  location?: string;
  isOverdue: boolean;
  severity: 'accent' | 'success' | 'warning' | 'danger' | 'info';
  meta?: Record<string, unknown>;
}

export async function listCalendarEvents(options: { start?: string; end?: string; orderType?: string; status?: string } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const [orders, tasks, assignments, schedules, karigars] = await Promise.all([
    store.database().collection<OrderDocument>('orders').find({ is_deleted: 0 }).toArray(),
    store.database().collection<WorkTaskDocument>('work_tasks').find({}).toArray(),
    store.database().collection<KarigarAssignmentDocument>('karigar_assignments').find({ work_status: { $ne: 'CANCELLED' } }).toArray(),
    store.database().collection<CalendarEventDocument>('calendar_events').find({}).toArray(),
    store.database().collection<KarigarDocument>('karigars').find({}).toArray(),
  ]);
  const orderMap = new Map(orders.map(order => [order._id, order]));
  const karigarMap = new Map(karigars.map(karigar => [karigar._id, karigar]));
  const today = todayIST();
  const items: CalendarItem[] = [];
  const matchesOrderFilter = (order: OrderDocument) => (!options.orderType || order.order_type === options.orderType) && (!options.status || order.status === options.status);
  const inRange = (date: string) => !options.start || !options.end || (date >= options.start && date <= options.end);
  for (const order of orders) {
    if (!matchesOrderFilter(order)) continue;
    const isDone = ['COMPLETED', 'DELIVERED', 'CANCELLED'].includes(order.status);
    const isOverdue = !isDone && order.due_date < today;
    if (inRange(order.due_date)) items.push({ id: `due-${order._id}`, sourceType: 'ORDER_DUE', title: `${order.order_code}: ${order.title} (${order.customer_name_snapshot})`, date: order.due_date, startDatetime: `${order.due_date}T09:00`, endDatetime: `${order.due_date}T18:00`, status: order.status, orderType: order.order_type, orderId: order._id, orderCode: order.order_code, isOverdue, severity: order.status === 'CANCELLED' ? 'info' : isOverdue ? 'danger' : isDone ? 'success' : 'accent', meta: { priority: order.priority, customerName: order.customer_name_snapshot } });
    if (order.order_type === 'EVENT_PRODUCTION' && order.event_date && inRange(order.event_date)) items.push({ id: `event-${order._id}`, sourceType: 'EVENT_DATE', title: `Event: ${order.event_name || order.title}`, date: order.event_date, startDatetime: `${order.event_date}T08:00`, endDatetime: `${order.event_date}T23:00`, status: order.status, orderType: order.order_type, orderId: order._id, orderCode: order.order_code, location: order.event_venue || undefined, isOverdue: !isDone && order.event_date < today, severity: 'warning', meta: { venue: order.event_venue, eventType: order.event_type } });
  }
  for (const task of tasks) {
    const order = orderMap.get(task.order_id);
    if (!order || !matchesOrderFilter(order) || !inRange(task.expected_completion_date)) continue;
    const overdue = task.status !== 'COMPLETED' && task.expected_completion_date < today;
    const karigarName = task.karigar_id ? karigarMap.get(task.karigar_id)?.full_name : undefined;
    items.push({ id: `task-${task._id}`, sourceType: 'TASK_DEADLINE', title: `Task (${order.order_code}): ${task.title}${karigarName ? ` — ${karigarName}` : ''}`, date: task.expected_completion_date, startDatetime: `${task.expected_completion_date}T10:00`, endDatetime: `${task.expected_completion_date}T17:00`, status: task.status, orderType: order.order_type, orderId: order._id, orderCode: order.order_code, karigarId: task.karigar_id ?? undefined, karigarName, isOverdue: overdue, severity: overdue ? 'danger' : task.status === 'COMPLETED' ? 'success' : 'info', meta: { progressPercent: task.progress_percent } });
  }
  for (const assignment of assignments) {
    const order = orderMap.get(assignment.order_id);
    const karigar = karigarMap.get(assignment.karigar_id);
    const date = assignment.expected_completion_date || assignment.assigned_date;
    if (!order || !karigar || !matchesOrderFilter(order) || !inRange(date)) continue;
    items.push({ id: `assign-${assignment._id}`, sourceType: 'KARIGAR_ASSIGNMENT', title: `Crew: ${karigar.full_name} on ${order.order_code}`, date, startDatetime: `${date}T09:00`, endDatetime: `${date}T18:00`, status: assignment.work_status, orderType: order.order_type, orderId: order._id, orderCode: order.order_code, karigarId: karigar._id, karigarName: karigar.full_name, isOverdue: assignment.work_status !== 'COMPLETED' && date < today, severity: 'info', meta: { workDescription: assignment.work_description } });
  }
  for (const event of schedules) {
    const date = event.start_datetime.slice(0, 10);
    if (!inRange(date)) continue;
    const order = event.order_id ? orderMap.get(event.order_id) : null;
    const karigar = event.karigar_id ? karigarMap.get(event.karigar_id) : null;
    items.push({ id: event._id, sourceType: 'SCHEDULE', title: event.title, date, startDatetime: event.start_datetime, endDatetime: event.end_datetime, status: event.event_type, orderId: event.order_id ?? undefined, orderCode: order?.order_code, karigarId: event.karigar_id ?? undefined, karigarName: karigar?.full_name, location: event.location ?? undefined, isOverdue: false, severity: 'accent', meta: { eventType: event.event_type, notes: event.notes, rawEvent: toApiDocument(event) } });
  }
  items.sort((first, second) => first.startDatetime.localeCompare(second.startDatetime));
  return { events: items };
}
