import type { ClientSession, Document } from 'mongodb';
import { MongoDomainError, type MongoDomainStore } from './common';
import type { CalendarEventDocument, KarigarAssignmentDocument, OrderDocument, WorkTaskDocument } from './models';

export interface ScheduleInterval {
  startMs: number;
  endMs: number;
  normalizedStart: string;
  normalizedEnd: string;
}

export interface MongoScheduleConflict {
  source: 'CALENDAR_EVENT' | 'KARIGAR_ASSIGNMENT' | 'WORK_TASK';
  id: string;
  title: string;
  startDatetime: string;
  endDatetime: string;
  orderCode?: string | null;
  detail: string;
}

interface ScheduleLockDocument extends Document {
  _id: string;
  next_seq: number;
}

export async function ensureScheduleLockDocuments(store: MongoDomainStore, karigarIds: Array<string | null | undefined>): Promise<void> {
  const ids = [...new Set(karigarIds.filter((id): id is string => Boolean(id)))].sort();
  const locks = store.database().collection<ScheduleLockDocument>('code_counters');
  for (const karigarId of ids) {
    const lockId = `schedule:${karigarId}`;
    try {
      await locks.updateOne({ _id: lockId }, { $setOnInsert: { next_seq: 0 } }, { upsert: true });
    } catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 11000) throw error;
      if (!await locks.findOne({ _id: lockId })) throw error;
    }
  }
}

function parseDateTime(value: string | null | undefined) {
  const normalized = String(value ?? '').trim();
  const match = normalized.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
  if (!match) return null;
  const date = match[1];
  const time = match[2] ?? null;
  if (time) {
    const [hour, minute] = time.split(':').map(Number);
    if (hour > 23 || minute > 59) return null;
  }
  return { date, time };
}

function istEpoch(date: string, time: string): number {
  const value = Date.parse(`${date}T${time}:00+05:30`);
  return Number.isNaN(value) ? 0 : value;
}

function nextDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

export function normalizeScheduleInterval(startValue: string, endValue: string): ScheduleInterval | null {
  const startParts = parseDateTime(startValue);
  if (!startParts) return null;
  const endParts = parseDateTime(endValue) ?? startParts;
  const startTime = startParts.time ?? '00:00';
  const startMs = istEpoch(startParts.date, startTime);
  const endMs = endParts.time
    ? istEpoch(endParts.date, endParts.time)
    : istEpoch(nextDate(endParts.date), '00:00');
  const safeEndMs = endMs === startMs ? startMs + 60_000 : endMs;
  return {
    startMs,
    endMs: safeEndMs,
    normalizedStart: `${startParts.date}T${startTime}`,
    normalizedEnd: endParts.time ? `${endParts.date}T${endParts.time}` : `${endParts.date}T23:59`,
  };
}

export function scheduleIntervalsOverlap(first: ScheduleInterval, second: ScheduleInterval): boolean {
  return first.startMs < second.endMs && second.startMs < first.endMs;
}

export async function acquireScheduleLocks(store: MongoDomainStore, karigarIds: Array<string | null | undefined>, session: ClientSession): Promise<void> {
  const ids = [...new Set(karigarIds.filter((id): id is string => Boolean(id)))].sort();
  const locks = store.database().collection<ScheduleLockDocument>('code_counters');
  for (const karigarId of ids) {
    const result = await locks.findOneAndUpdate(
      { _id: `schedule:${karigarId}` },
      { $inc: { next_seq: 1 } },
      { returnDocument: 'after', session }
    );
    if (!result) throw new MongoDomainError('Schedule lock is not initialized for the selected karigar.', 409, 'conflict');
  }
}

function shortRange(start: string, end: string): string {
  const startDate = start.slice(0, 10);
  const endDate = end.slice(0, 10);
  const startTime = start.length >= 16 ? start.slice(11, 16) : '';
  const endTime = end.length >= 16 ? end.slice(11, 16) : '';
  return startDate === endDate && startTime && endTime ? `${startDate} ${startTime}–${endTime}` : startDate === endDate ? startDate : `${start} to ${end}`;
}

export async function findMongoScheduleConflicts(
  store: MongoDomainStore,
  input: { karigarId: string; startDatetime: string; endDatetime: string; excludeCalendarEventId?: string | null; excludeAssignmentId?: string | null; excludeTaskId?: string | null },
  session: ClientSession
): Promise<MongoScheduleConflict[]> {
  const requested = normalizeScheduleInterval(input.startDatetime, input.endDatetime);
  if (!requested) return [];
  const [events, assignments, tasks] = await Promise.all([
    store.database().collection<CalendarEventDocument>('calendar_events').find({
      karigar_id: input.karigarId,
      ...(input.excludeCalendarEventId ? { _id: { $ne: input.excludeCalendarEventId } } : {}),
    }, { session }).toArray(),
    store.database().collection<KarigarAssignmentDocument>('karigar_assignments').find({
      karigar_id: input.karigarId, work_status: { $nin: ['CANCELLED', 'COMPLETED'] },
      ...(input.excludeAssignmentId ? { _id: { $ne: input.excludeAssignmentId } } : {}),
    }, { session }).toArray(),
    store.database().collection<WorkTaskDocument>('work_tasks').find({
      karigar_id: input.karigarId, status: { $ne: 'COMPLETED' },
      ...(input.excludeTaskId ? { _id: { $ne: input.excludeTaskId } } : {}),
    }, { session }).toArray(),
  ]);
  const orders = store.database().collection<OrderDocument>('orders');
  const conflicts: MongoScheduleConflict[] = [];
  for (const event of events) {
    const existing = normalizeScheduleInterval(event.start_datetime, event.end_datetime);
    if (existing && scheduleIntervalsOverlap(requested, existing)) {
      const range = shortRange(existing.normalizedStart, existing.normalizedEnd);
      conflicts.push({ source: 'CALENDAR_EVENT', id: event._id, title: event.title, startDatetime: existing.normalizedStart, endDatetime: existing.normalizedEnd, detail: `Calendar event "${event.title}" (${range})` });
    }
  }
  for (const assignment of assignments) {
    const order = await orders.findOne({ _id: assignment.order_id, is_deleted: 0 }, { session });
    if (!order || order.status === 'CANCELLED') continue;
    const endDate = assignment.expected_completion_date && assignment.expected_completion_date >= assignment.assigned_date ? assignment.expected_completion_date : assignment.assigned_date;
    const existing = normalizeScheduleInterval(assignment.assigned_date, endDate);
    if (existing && scheduleIntervalsOverlap(requested, existing)) {
      const title = assignment.work_description || order.title;
      const span = assignment.assigned_date === endDate ? assignment.assigned_date : `${assignment.assigned_date} to ${endDate}`;
      conflicts.push({ source: 'KARIGAR_ASSIGNMENT', id: assignment._id, title, startDatetime: existing.normalizedStart, endDatetime: existing.normalizedEnd, orderCode: order.order_code, detail: `Assigned to ${order.order_code} (${title}, ${span})` });
    }
  }
  for (const task of tasks) {
    const order = await orders.findOne({ _id: task.order_id, is_deleted: 0 }, { session });
    if (!order || order.status === 'CANCELLED') continue;
    const endDate = task.expected_completion_date >= task.start_date ? task.expected_completion_date : task.start_date;
    const existing = normalizeScheduleInterval(task.start_date, endDate);
    if (existing && scheduleIntervalsOverlap(requested, existing)) {
      const span = task.start_date === endDate ? task.start_date : `${task.start_date} to ${endDate}`;
      conflicts.push({ source: 'WORK_TASK', id: task._id, title: task.title, startDatetime: existing.normalizedStart, endDatetime: existing.normalizedEnd, orderCode: order.order_code, detail: `Work task "${task.title}" on ${order.order_code} (${span})` });
    }
  }
  return conflicts;
}

export function mongoScheduleConflictMessage(conflicts: MongoScheduleConflict[]): string {
  if (conflicts.length === 0) return '';
  const summary = conflicts.slice(0, 3).map(conflict => conflict.detail).join('; ');
  const more = conflicts.length > 3 ? ` (+${conflicts.length - 3} more)` : '';
  return `Schedule conflict detected for selected worker: ${summary}${more}.`;
}

export function assertScheduleRange(start: string, end: string): ScheduleInterval {
  const interval = normalizeScheduleInterval(start, end);
  if (!interval) throw new MongoDomainError('Invalid start or end date/time format.');
  if (interval.endMs < interval.startMs) throw new MongoDomainError('End date/time must be after start date/time.');
  return interval;
}
