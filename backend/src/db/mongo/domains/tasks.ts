import { z } from 'zod';
import type { ClientSession, Filter } from 'mongodb';
import { defaultMongoDomainStore, MongoDomainError, newMongoId, normalizeDomainWriteError, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import type { DailyTaskNote, KarigarAssignmentDocument, KarigarDocument, OrderDocument, TaskStatus, WorkTaskDocument } from './models';
import { todayIST } from '../../../utils/dates';
import { acquireScheduleLocks, ensureScheduleLockDocuments, findMongoScheduleConflicts, mongoScheduleConflictMessage } from './schedule';

const createTaskSchema = z.object({
  orderId: z.string().min(1), karigarId: z.string().optional().nullable(), assignmentId: z.string().optional().nullable(),
  title: z.string().trim().min(2).max(180), description: z.string().trim().max(1000).optional().nullable(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  progressPercent: z.coerce.number().int().min(0).max(100).default(0),
  status: z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'BLOCKED']).default('PENDING'),
  initialNote: z.string().trim().max(500).optional(),
});

const updateTaskSchema = z.object({
  title: z.string().trim().min(2).max(180).optional(), description: z.string().trim().max(1000).optional().nullable(),
  karigarId: z.string().optional().nullable(), expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  progressPercent: z.coerce.number().int().min(0).max(100).optional(),
  status: z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'BLOCKED']).optional(),
  appendNote: z.string().trim().min(1).max(500).optional(),
});

const taskNotesSchema = z.array(z.object({ date: z.string(), note: z.string() }));

export async function listWorkTasks(options: { orderId?: string; karigarId?: string; status?: TaskStatus } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<WorkTaskDocument> = {};
  if (options.orderId) filter.order_id = options.orderId;
  if (options.karigarId) filter.karigar_id = options.karigarId;
  if (options.status) filter.status = options.status;
  const [tasks, orders, karigars] = await Promise.all([
    store.database().collection<WorkTaskDocument>('work_tasks').find(filter).sort({ expected_completion_date: 1, created_at: -1 }).toArray(),
    store.database().collection<OrderDocument>('orders').find({ is_deleted: 0 }).toArray(),
    store.database().collection<KarigarDocument>('karigars').find({}).toArray(),
  ]);
  const orderById = new Map(orders.map(order => [order._id, order]));
  const karigarById = new Map(karigars.map(karigar => [karigar._id, karigar]));
  return { tasks: tasks.filter(task => orderById.has(task.order_id)).map(task => ({
    ...toApiDocument(task), order_code: orderById.get(task.order_id)?.order_code,
    order_title: orderById.get(task.order_id)?.title,
    karigar_name: task.karigar_id ? karigarById.get(task.karigar_id)?.full_name ?? null : null,
    karigar_code: task.karigar_id ? karigarById.get(task.karigar_id)?.karigar_code ?? null : null,
    isOverdue: task.status !== 'COMPLETED' && task.expected_completion_date < todayIST(),
    dailyNotes: taskNotesSchema.parse(JSON.parse(task.daily_notes_json)),
  })) };
}

export async function getWorkTask(taskId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const task = await store.database().collection<WorkTaskDocument>('work_tasks').findOne({ _id: taskId });
  if (!task) throw new MongoDomainError('Work task not found.', 404, 'not_found');
  const [order, karigar] = await Promise.all([
    store.database().collection<OrderDocument>('orders').findOne({ _id: task.order_id }),
    task.karigar_id ? store.database().collection<KarigarDocument>('karigars').findOne({ _id: task.karigar_id }) : Promise.resolve(null),
  ]);
  if (!order) throw new MongoDomainError('Task order not found.', 404, 'not_found');
  return { task: { ...toApiDocument(task), dailyNotes: taskNotesSchema.parse(JSON.parse(task.daily_notes_json)) }, order: toApiDocument(order), karigar: karigar ? toApiDocument(karigar) : null };
}

export async function createWorkTask(input: unknown, adminId: string, ipAddress?: string | null, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = createTaskSchema.parse(input);
  const referencedAssignment = body.assignmentId && !body.karigarId
    ? await store.database().collection<KarigarAssignmentDocument>('karigar_assignments').findOne({ _id: body.assignmentId })
    : null;
  await ensureScheduleLockDocuments(store, [body.karigarId ?? referencedAssignment?.karigar_id]);
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: body.orderId, is_deleted: 0 }, { session });
      if (!order) throw new MongoDomainError('Order not found.', 404, 'not_found');
      let karigar: KarigarDocument | null = null;
      if (body.karigarId) {
        karigar = await store.database().collection<KarigarDocument>('karigars').findOne({ _id: body.karigarId, is_active: 1 }, { session });
        if (!karigar) throw new MongoDomainError('Karigar not found or inactive.', 404, 'not_found');
      }
      let assignment: KarigarAssignmentDocument | null = null;
      if (body.assignmentId) {
        assignment = await store.database().collection<KarigarAssignmentDocument>('karigar_assignments').findOne({ _id: body.assignmentId, order_id: body.orderId }, { session });
        if (!assignment) throw new MongoDomainError('Assignment does not belong to the selected order.', 404, 'not_found');
        if (karigar && assignment.karigar_id !== karigar._id) throw new MongoDomainError('Task karigar must match the selected assignment.');
        karigar ??= await store.database().collection<KarigarDocument>('karigars').findOne({ _id: assignment.karigar_id }, { session });
      }
      if (karigar) {
        await acquireScheduleLocks(store, [karigar._id], session);
        const conflicts = await findMongoScheduleConflicts(store, { karigarId: karigar._id, startDatetime: body.startDate, endDatetime: body.expectedCompletionDate }, session);
        if (conflicts.length) throw new MongoDomainError(mongoScheduleConflictMessage(conflicts), 409, 'conflict');
      }
      const now = new Date().toISOString();
      const status: TaskStatus = body.progressPercent === 100 ? 'COMPLETED' : body.status;
      const notes: DailyTaskNote[] = body.initialNote ? [{ date: todayIST(), note: body.initialNote }] : [];
      const task: WorkTaskDocument = {
        _id: newMongoId(), order_id: body.orderId, karigar_id: karigar?._id ?? null, assignment_id: assignment?._id ?? null,
        title: body.title, description: body.description || null, start_date: body.startDate,
        expected_completion_date: body.expectedCompletionDate, completed_date: status === 'COMPLETED' ? todayIST() : null,
        progress_percent: body.progressPercent, status, daily_notes_json: JSON.stringify(notes), created_at: now, updated_at: now,
      };
      await store.database().collection<WorkTaskDocument>('work_tasks').insertOne(task, { session });
      await writeMongoActivity(store, { adminId, action: 'WORK_TASK_CREATED', entityType: 'ORDER', entityId: body.orderId, summary: `Created task "${body.title}" on ${order.order_code}`, ipAddress }, session);
      return { task: { ...toApiDocument(task), dailyNotes: notes } };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function updateWorkTask(taskId: string, input: unknown, adminId: string, ipAddress?: string | null, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = updateTaskSchema.parse(input);
  const previous = await store.database().collection<WorkTaskDocument>('work_tasks').findOne({ _id: taskId });
  await ensureScheduleLockDocuments(store, [previous?.karigar_id, body.karigarId]);
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const tasks = store.database().collection<WorkTaskDocument>('work_tasks');
      const existing = await tasks.findOne({ _id: taskId }, { session });
      if (!existing) throw new MongoDomainError('Work task not found.', 404, 'not_found');
      const nextKarigarId = body.karigarId !== undefined ? body.karigarId : existing.karigar_id;
      if (nextKarigarId) {
        const karigar = await store.database().collection<KarigarDocument>('karigars').findOne({ _id: nextKarigarId, is_active: 1 }, { session });
        if (!karigar) throw new MongoDomainError('Karigar not found or inactive.', 404, 'not_found');
      }
      await acquireScheduleLocks(store, [existing.karigar_id, nextKarigarId], session);
      if (nextKarigarId) {
        const conflicts = await findMongoScheduleConflicts(store, {
          karigarId: nextKarigarId, startDatetime: existing.start_date,
          endDatetime: body.expectedCompletionDate ?? existing.expected_completion_date, excludeTaskId: taskId,
        }, session);
        if (conflicts.length) throw new MongoDomainError(mongoScheduleConflictMessage(conflicts), 409, 'conflict');
      }
      let notes: DailyTaskNote[];
      try { notes = taskNotesSchema.parse(JSON.parse(existing.daily_notes_json)); } catch { notes = []; }
      if (body.appendNote) notes.push({ date: todayIST(), note: body.appendNote });
      let progress = body.progressPercent ?? existing.progress_percent;
      let status: TaskStatus = body.status ?? existing.status;
      if (body.status === 'COMPLETED' && body.progressPercent === undefined) progress = 100;
      if (progress === 100 && !body.status) status = 'COMPLETED';
      if (existing.status === 'COMPLETED' && status !== 'COMPLETED') {
        throw new MongoDomainError('Completed work tasks cannot be reopened.', 409, 'conflict');
      }
      if (status === 'COMPLETED' && progress !== 100) {
        throw new MongoDomainError('A completed work task must have 100% progress.');
      }
      if (progress === 100 && status !== 'COMPLETED') {
        throw new MongoDomainError('A work task at 100% progress must be marked completed.');
      }
      const now = new Date().toISOString();
      const updated: WorkTaskDocument = {
        ...existing, title: body.title ?? existing.title,
        description: body.description !== undefined ? body.description : existing.description,
        karigar_id: nextKarigarId ?? null,
        expected_completion_date: body.expectedCompletionDate ?? existing.expected_completion_date,
        progress_percent: progress, status,
        completed_date: status === 'COMPLETED' ? existing.completed_date || todayIST() : null,
        daily_notes_json: JSON.stringify(notes), updated_at: now,
      };
      await tasks.replaceOne({ _id: taskId }, updated, { session });
      await writeMongoActivity(store, { adminId, action: 'WORK_TASK_UPDATED', entityType: 'ORDER', entityId: existing.order_id, summary: `Task "${updated.title}" updated (${progress}% - ${status})`, ipAddress }, session);
      return { task: { ...toApiDocument(updated), dailyNotes: notes } };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function deleteWorkTask(taskId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const result = await store.database().collection<WorkTaskDocument>('work_tasks').deleteOne({ _id: taskId });
  if (result.deletedCount === 0) throw new MongoDomainError('Task not found.', 404, 'not_found');
  return { ok: true };
}
