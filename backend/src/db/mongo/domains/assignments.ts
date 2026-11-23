import { z } from 'zod';
import type { ClientSession, Filter } from 'mongodb';
import { defaultMongoDomainStore, MongoDomainError, newMongoId, normalizeDomainWriteError, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import type { KarigarAssignmentDocument, KarigarDocument, OrderDocument, WorkStatus } from './models';
import { acquireScheduleLocks, ensureScheduleLockDocuments, findMongoScheduleConflicts, mongoScheduleConflictMessage } from './schedule';

export const assignmentInputSchema = z.object({
  orderId: z.string().min(1), karigarId: z.string().min(1),
  assignedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  workDescription: z.string().trim().min(2).max(500),
  paymentType: z.enum(['DAILY_WAGE', 'FIXED_PER_ORDER', 'CUSTOM']),
  agreedRatePaise: z.coerce.number().int().min(0),
  notes: z.string().trim().max(500).optional().nullable(),
});

const assignmentUpdateSchema = z.object({
  workStatus: z.enum(['ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']).optional(),
  workDescription: z.string().trim().min(2).max(500).optional(),
  expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  agreedRatePaise: z.coerce.number().int().min(0).optional(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export async function listKarigarAssignments(options: { orderId?: string; karigarId?: string; workStatus?: WorkStatus } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<KarigarAssignmentDocument> = {};
  if (options.orderId) filter.order_id = options.orderId;
  if (options.karigarId) filter.karigar_id = options.karigarId;
  if (options.workStatus) filter.work_status = options.workStatus;
  const [rows, orders, karigars] = await Promise.all([
    store.database().collection<KarigarAssignmentDocument>('karigar_assignments').find(filter).sort({ assigned_date: -1 }).toArray(),
    store.database().collection<OrderDocument>('orders').find({ is_deleted: 0 }).toArray(),
    store.database().collection<KarigarDocument>('karigars').find({}).toArray(),
  ]);
  const ordersById = new Map(orders.map(order => [order._id, order]));
  const karigarsById = new Map(karigars.map(karigar => [karigar._id, karigar]));
  return { assignments: rows.filter(row => ordersById.has(row.order_id)).map(row => ({
    ...toApiDocument(row), order_code: ordersById.get(row.order_id)?.order_code,
    order_title: ordersById.get(row.order_id)?.title, order_status: ordersById.get(row.order_id)?.status,
    due_date: ordersById.get(row.order_id)?.due_date, karigar_code: karigarsById.get(row.karigar_id)?.karigar_code,
    karigar_name: karigarsById.get(row.karigar_id)?.full_name,
  })) };
}

export async function getKarigarAssignment(assignmentId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const assignment = await store.database().collection<KarigarAssignmentDocument>('karigar_assignments').findOne({ _id: assignmentId });
  if (!assignment) throw new MongoDomainError('Assignment not found.', 404, 'not_found');
  const [order, karigar] = await Promise.all([
    store.database().collection<OrderDocument>('orders').findOne({ _id: assignment.order_id }),
    store.database().collection<KarigarDocument>('karigars').findOne({ _id: assignment.karigar_id }),
  ]);
  if (!order || !karigar) throw new MongoDomainError('Assignment reference is missing.', 404, 'not_found');
  return { assignment: toApiDocument(assignment), order: toApiDocument(order), karigar: toApiDocument(karigar) };
}

export async function createKarigarAssignments(input: unknown, adminId: string, ipAddress?: string | null, store: MongoDomainStore = defaultMongoDomainStore) {
  const hasAssignments = typeof input === 'object' && input !== null && 'assignments' in input;
  const assignmentsValue = hasAssignments ? input.assignments : [input];
  const items = z.array(assignmentInputSchema).min(1).parse(assignmentsValue);
  await ensureScheduleLockDocuments(store, items.map(item => item.karigarId));
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const collection = store.database().collection<KarigarAssignmentDocument>('karigar_assignments');
      const ids: string[] = [];
      const now = new Date().toISOString();
      for (const item of items) {
        const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: item.orderId, is_deleted: 0 }, { session });
        if (!order) throw new MongoDomainError('Order not found.', 404, 'not_found');
        const karigar = await store.database().collection<KarigarDocument>('karigars').findOne({ _id: item.karigarId, is_active: 1 }, { session });
        if (!karigar) throw new MongoDomainError('Karigar not found or inactive.', 404, 'not_found');
        const endDate = item.expectedCompletionDate && item.expectedCompletionDate >= item.assignedDate ? item.expectedCompletionDate : item.assignedDate;
        await acquireScheduleLocks(store, [item.karigarId], session);
        const conflicts = await findMongoScheduleConflicts(store, { karigarId: item.karigarId, startDatetime: item.assignedDate, endDatetime: endDate }, session);
        if (conflicts.length) throw new MongoDomainError(mongoScheduleConflictMessage(conflicts), 409, 'conflict');
        const id = newMongoId();
        const assignment: KarigarAssignmentDocument = {
          _id: id, order_id: item.orderId, karigar_id: item.karigarId, assigned_date: item.assignedDate,
          expected_completion_date: item.expectedCompletionDate || null, work_description: item.workDescription,
          payment_type: item.paymentType, agreed_rate_paise: item.agreedRatePaise, work_status: 'ASSIGNED',
          completed_at: null, notes: item.notes || null, created_at: now, updated_at: now,
        };
        await collection.insertOne(assignment, { session });
        ids.push(id);
        await writeMongoActivity(store, { adminId, action: 'KARIGAR_ASSIGNED', entityType: 'ORDER', entityId: item.orderId, summary: `Assigned ${karigar.full_name} to ${order.order_code}: ${item.workDescription}`, metadata: { assignmentId: id, karigarId: item.karigarId }, ipAddress }, session);
      }
      return { assignmentIds: ids };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function updateKarigarAssignment(assignmentId: string, input: unknown, adminId: string, ipAddress?: string | null, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = assignmentUpdateSchema.parse(input);
  const previous = await store.database().collection<KarigarAssignmentDocument>('karigar_assignments').findOne({ _id: assignmentId });
  await ensureScheduleLockDocuments(store, [previous?.karigar_id]);
  return runDomainTransaction(store, async (session: ClientSession) => {
    const collection = store.database().collection<KarigarAssignmentDocument>('karigar_assignments');
    const existing = await collection.findOne({ _id: assignmentId }, { session });
    if (!existing) throw new MongoDomainError('Assignment not found.', 404, 'not_found');
    const endDate = body.expectedCompletionDate !== undefined
      ? (body.expectedCompletionDate && body.expectedCompletionDate >= existing.assigned_date ? body.expectedCompletionDate : existing.assigned_date)
      : existing.expected_completion_date && existing.expected_completion_date >= existing.assigned_date ? existing.expected_completion_date : existing.assigned_date;
    await acquireScheduleLocks(store, [existing.karigar_id], session);
    const nextStatus = body.workStatus ?? existing.work_status;
    if (!['COMPLETED', 'CANCELLED'].includes(nextStatus)) {
      const conflicts = await findMongoScheduleConflicts(store, {
        karigarId: existing.karigar_id, startDatetime: existing.assigned_date, endDatetime: endDate, excludeAssignmentId: assignmentId,
      }, session);
      if (conflicts.length) throw new MongoDomainError(mongoScheduleConflictMessage(conflicts), 409, 'conflict');
    }
    const now = new Date().toISOString();
    const updated: KarigarAssignmentDocument = {
      ...existing,
      work_status: nextStatus,
      work_description: body.workDescription ?? existing.work_description,
      expected_completion_date: body.expectedCompletionDate !== undefined ? body.expectedCompletionDate : existing.expected_completion_date,
      agreed_rate_paise: body.agreedRatePaise ?? existing.agreed_rate_paise,
      completed_at: nextStatus === 'COMPLETED' ? existing.completed_at || now : existing.completed_at,
      notes: body.notes !== undefined ? body.notes : existing.notes,
      updated_at: now,
    };
    await collection.replaceOne({ _id: assignmentId }, updated, { session });
    await writeMongoActivity(store, { adminId, action: 'KARIGAR_ASSIGNMENT_UPDATED', entityType: 'ORDER', entityId: existing.order_id, summary: `Updated assignment ${assignmentId} (${nextStatus})`, ipAddress }, session);
    return { assignment: toApiDocument(updated) };
  });
}
