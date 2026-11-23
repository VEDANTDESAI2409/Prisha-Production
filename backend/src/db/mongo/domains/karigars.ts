import { z } from 'zod';
import type { ClientSession, Filter } from 'mongodb';
import { defaultMongoDomainStore, escapedSearch, MongoDomainError, newMongoId, nextMongoSequentialCode, normalizeDomainWriteError, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import type { AttendanceDocument, KarigarAssignmentDocument, KarigarDocument } from './models';

export const karigarInputSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  mobile: z.string().trim().min(7).max(20),
  address: z.string().trim().max(300).optional().nullable(),
  skills: z.array(z.string().trim()).default([]),
  workCategory: z.string().trim().max(80).optional().nullable(),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  paymentType: z.enum(['DAILY_WAGE', 'FIXED_PER_ORDER', 'CUSTOM']),
  defaultRatePaise: z.coerce.number().int().min(0),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export type KarigarInput = z.infer<typeof karigarInputSchema>;

export interface KarigarListOptions {
  status?: 'active' | 'inactive' | 'all';
  paymentType?: KarigarDocument['payment_type'];
  search?: string;
  page?: number;
  limit?: number;
}

export async function listKarigars(options: KarigarListOptions = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const page = Math.max(1, Math.trunc(options.page ?? 1));
  const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 50)));
  const filter: Filter<KarigarDocument> = {};
  if (options.status === 'active') filter.is_active = 1;
  if (options.status === 'inactive') filter.is_active = 0;
  if (options.paymentType) filter.payment_type = options.paymentType;
  if (options.search?.trim()) {
    const search = escapedSearch(options.search.trim());
    filter.$or = [{ full_name: search }, { karigar_code: search }, { mobile: search }, { work_category: search }];
  }
  const collection = store.database().collection<KarigarDocument>('karigars');
  const [total, rows] = await Promise.all([
    collection.countDocuments(filter),
    collection.find(filter).sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  const assignments = store.database().collection<KarigarAssignmentDocument>('karigar_assignments');
  const karigars = await Promise.all(rows.map(async row => {
    const activeAssignments = await assignments.countDocuments({ karigar_id: row._id, work_status: { $in: ['ASSIGNED', 'IN_PROGRESS'] } });
    return { ...toApiDocument(row), skills: z.array(z.string()).parse(JSON.parse(row.skills_json)), activeAssignments };
  }));
  return { karigars, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

export async function getKarigar(karigarId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const karigar = await store.database().collection<KarigarDocument>('karigars').findOne({ _id: karigarId });
  if (!karigar) throw new MongoDomainError('Karigar not found.', 404, 'not_found');
  const [assignments, attendance] = await Promise.all([
    store.database().collection<KarigarAssignmentDocument>('karigar_assignments').find({ karigar_id: karigarId }).sort({ assigned_date: -1 }).toArray(),
    store.database().collection<AttendanceDocument>('attendance').find({ karigar_id: karigarId }).sort({ attendance_date: -1 }).limit(100).toArray(),
  ]);
  return {
    karigar: { ...toApiDocument(karigar), skills: z.array(z.string()).parse(JSON.parse(karigar.skills_json)) },
    assignments: assignments.map(toApiDocument),
    attendance: attendance.map(toApiDocument),
  };
}

export async function createKarigar(input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = karigarInputSchema.parse(input);
  const mobile = body.mobile.replace(/\s+/g, '');
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const collection = store.database().collection<KarigarDocument>('karigars');
      const duplicate = await collection.findOne({ mobile, is_active: 1 }, { session });
      if (duplicate) throw new MongoDomainError(`Active karigar ${duplicate.karigar_code} (${duplicate.full_name}) already uses mobile ${mobile}.`, 409, 'duplicate');
      const id = newMongoId();
      const code = await nextMongoSequentialCode(store, 'KRG', 'KRG', 4, session);
      const now = new Date().toISOString();
      const document: KarigarDocument = {
        _id: id, karigar_code: code, full_name: body.fullName, mobile, address: body.address || null,
        skills_json: JSON.stringify(body.skills), work_category: body.workCategory || null, joining_date: body.joiningDate,
        payment_type: body.paymentType, default_rate_paise: body.defaultRatePaise, is_active: 1, notes: body.notes || null,
        is_demo: 0, created_at: now, updated_at: now,
      };
      await collection.insertOne(document, { session });
      await writeMongoActivity(store, { adminId, action: 'KARIGAR_CREATED', entityType: 'KARIGAR', entityId: id, summary: `Added karigar ${code} (${body.fullName})` }, session);
      return { karigar: { ...toApiDocument(document), skills: body.skills } };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function updateKarigar(karigarId: string, input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = karigarInputSchema.parse(input);
  const mobile = body.mobile.replace(/\s+/g, '');
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const collection = store.database().collection<KarigarDocument>('karigars');
      const existing = await collection.findOne({ _id: karigarId }, { session });
      if (!existing) throw new MongoDomainError('Karigar not found.', 404, 'not_found');
      const duplicate = await collection.findOne({ mobile, is_active: 1, _id: { $ne: karigarId } }, { session });
      if (duplicate) throw new MongoDomainError('Mobile number already used by another active karigar.', 409, 'duplicate');
      const updated: KarigarDocument = {
        ...existing, full_name: body.fullName, mobile, address: body.address || null,
        skills_json: JSON.stringify(body.skills), work_category: body.workCategory || null,
        joining_date: body.joiningDate, payment_type: body.paymentType,
        default_rate_paise: body.defaultRatePaise, notes: body.notes || null, updated_at: new Date().toISOString(),
      };
      await collection.replaceOne({ _id: karigarId }, updated, { session });
      await writeMongoActivity(store, { adminId, action: 'KARIGAR_UPDATED', entityType: 'KARIGAR', entityId: karigarId, summary: `Updated karigar ${existing.karigar_code} (${body.fullName})` }, session);
      return { karigar: { ...toApiDocument(updated), skills: body.skills } };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function setKarigarActive(karigarId: string, isActive: boolean, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const collection = store.database().collection<KarigarDocument>('karigars');
      const existing = await collection.findOne({ _id: karigarId }, { session });
      if (!existing) throw new MongoDomainError('Karigar not found.', 404, 'not_found');
      if (isActive) {
        const duplicate = await collection.findOne({ mobile: existing.mobile, is_active: 1, _id: { $ne: karigarId } }, { session });
        if (duplicate) throw new MongoDomainError('Cannot reactivate: mobile number is already used by an active karigar.', 409, 'duplicate');
      }
      await collection.updateOne({ _id: karigarId }, { $set: { is_active: isActive ? 1 : 0, updated_at: new Date().toISOString() } }, { session });
      await writeMongoActivity(store, { adminId, action: isActive ? 'KARIGAR_ACTIVATED' : 'KARIGAR_DEACTIVATED', entityType: 'KARIGAR', entityId: karigarId, summary: `${isActive ? 'Activated' : 'Deactivated'} karigar ${existing.full_name}` }, session);
      return { ok: true, isActive };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}
