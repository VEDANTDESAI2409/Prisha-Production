import { z } from 'zod';
import type { ClientSession, Filter } from 'mongodb';
import { defaultMongoDomainStore, MongoDomainError, newMongoId, normalizeDomainWriteError, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import type { AttendanceDocument, AttendanceStatus, BusinessSettingsDocument, KarigarDocument, OrderDocument } from './models';

const attendanceRecordSchema = z.object({
  karigarId: z.string().min(1), status: z.enum(['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE']),
  orderId: z.string().optional().nullable(), dailyRateOverridePaise: z.coerce.number().int().min(0).optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
});

const bulkAttendanceSchema = z.object({
  attendanceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), allowUpdate: z.boolean().default(false),
  records: z.array(attendanceRecordSchema).min(1),
});

export function computeAttendanceEarnedPaise(status: AttendanceStatus, dailyRatePaise: number, halfDayMultiplierBps: number): number {
  if (status === 'PRESENT') return dailyRatePaise;
  if (status === 'HALF_DAY') return Math.round((dailyRatePaise * halfDayMultiplierBps) / 10000);
  return 0;
}

export async function listAttendance(options: { date?: string; month?: string; karigarId?: string; orderId?: string } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<AttendanceDocument> = {};
  if (options.date) filter.attendance_date = options.date;
  else if (options.month) filter.attendance_date = { $regex: `^${options.month.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` };
  if (options.karigarId) filter.karigar_id = options.karigarId;
  if (options.orderId) filter.order_id = options.orderId;
  const [records, karigars, orders] = await Promise.all([
    store.database().collection<AttendanceDocument>('attendance').find(filter).sort({ attendance_date: -1 }).toArray(),
    store.database().collection<KarigarDocument>('karigars').find({}).toArray(),
    store.database().collection<OrderDocument>('orders').find({}).toArray(),
  ]);
  const karigarMap = new Map(karigars.map(row => [row._id, row]));
  const orderMap = new Map(orders.map(row => [row._id, row]));
  return { attendance: records.map(record => ({
    ...toApiDocument(record),
    karigar_code: karigarMap.get(record.karigar_id)?.karigar_code,
    karigar_name: karigarMap.get(record.karigar_id)?.full_name,
    payment_type: karigarMap.get(record.karigar_id)?.payment_type,
    default_rate_paise: karigarMap.get(record.karigar_id)?.default_rate_paise,
    order_code: record.order_id ? orderMap.get(record.order_id)?.order_code ?? null : null,
    order_title: record.order_id ? orderMap.get(record.order_id)?.title ?? null : null,
  })) };
}

export async function bulkMarkAttendance(input: unknown, adminId: string, ipAddress?: string | null, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = bulkAttendanceSchema.parse(input);
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const settings = await store.database().collection<BusinessSettingsDocument>('business_settings').findOne({ _id: '1' }, { session });
      const halfDayBps = Number(settings?.half_day_multiplier_bps ?? 5000);
      const fallbackDailyRate = Number(settings?.default_daily_wage_paise ?? 70000);
      const attendance = store.database().collection<AttendanceDocument>('attendance');
      const duplicates: string[] = [];
      let insertedCount = 0;
      let updatedCount = 0;
      const now = new Date().toISOString();
      for (const record of body.records) {
        const karigar = await store.database().collection<KarigarDocument>('karigars').findOne({ _id: record.karigarId }, { session });
        if (!karigar) throw new MongoDomainError(`Karigar not found: ${record.karigarId}`, 404, 'not_found');
        if (record.orderId) {
          const order = await store.database().collection<OrderDocument>('orders').findOne({ _id: record.orderId }, { session });
          if (!order) throw new MongoDomainError('Order not found.', 404, 'not_found');
        }
        const existing = await attendance.findOne({ karigar_id: karigar._id, attendance_date: body.attendanceDate }, { session });
        if (existing && !body.allowUpdate) {
          duplicates.push(karigar.full_name);
          continue;
        }
        const dailyRate = record.dailyRateOverridePaise !== undefined && record.dailyRateOverridePaise !== null
          ? record.dailyRateOverridePaise
          : karigar.payment_type === 'DAILY_WAGE' ? Number(karigar.default_rate_paise || fallbackDailyRate) : 0;
        const earned = computeAttendanceEarnedPaise(record.status, dailyRate, halfDayBps);
        if (existing) {
          await attendance.updateOne({ _id: existing._id }, { $set: {
            status: record.status, order_id: record.orderId || null, daily_rate_snapshot_paise: dailyRate,
            earned_paise: earned, notes: record.notes || null, marked_by_admin_id: adminId, updated_at: now,
          } }, { session });
          updatedCount++;
        } else {
          await attendance.insertOne({
            _id: newMongoId(), karigar_id: karigar._id, attendance_date: body.attendanceDate,
            status: record.status, order_id: record.orderId || null, daily_rate_snapshot_paise: dailyRate,
            earned_paise: earned, notes: record.notes || null, marked_by_admin_id: adminId,
            created_at: now, updated_at: now,
          }, { session });
          insertedCount++;
        }
      }
      if (duplicates.length) throw new MongoDomainError(`Attendance already exists on ${body.attendanceDate} for: ${duplicates.join(', ')}. Enable update mode to modify existing entries.`, 409, 'duplicate');
      await writeMongoActivity(store, { adminId, action: 'ATTENDANCE_MARKED', entityType: 'ATTENDANCE', summary: `Marked attendance for ${body.attendanceDate}: ${insertedCount} new, ${updatedCount} updated`, ipAddress }, session);
      return { insertedCount, updatedCount };
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function updateAttendance(attendanceId: string, input: unknown, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = attendanceRecordSchema.partial().parse(input);
  return runDomainTransaction(store, async (session: ClientSession) => {
    const attendance = store.database().collection<AttendanceDocument>('attendance');
    const existing = await attendance.findOne({ _id: attendanceId }, { session });
    if (!existing) throw new MongoDomainError('Attendance record not found.', 404, 'not_found');
    const karigarId = body.karigarId ?? existing.karigar_id;
    const karigar = await store.database().collection<KarigarDocument>('karigars').findOne({ _id: karigarId }, { session });
    if (!karigar) throw new MongoDomainError('Karigar not found.', 404, 'not_found');
    const orderId = body.orderId !== undefined ? body.orderId : existing.order_id;
    if (orderId && !await store.database().collection<OrderDocument>('orders').findOne({ _id: orderId }, { session })) throw new MongoDomainError('Order not found.', 404, 'not_found');
    const settings = await store.database().collection<BusinessSettingsDocument>('business_settings').findOne({ _id: '1' }, { session });
    const status = body.status ?? existing.status;
    const dailyRate = body.dailyRateOverridePaise !== undefined && body.dailyRateOverridePaise !== null ? body.dailyRateOverridePaise : existing.daily_rate_snapshot_paise;
    const updated: AttendanceDocument = {
      ...existing, karigar_id: karigarId, status, order_id: orderId || null,
      daily_rate_snapshot_paise: dailyRate,
      earned_paise: computeAttendanceEarnedPaise(status, dailyRate, Number(settings?.half_day_multiplier_bps ?? 5000)),
      notes: body.notes !== undefined ? body.notes : existing.notes, updated_at: new Date().toISOString(),
    };
    await attendance.replaceOne({ _id: attendanceId }, updated, { session });
    return { attendance: toApiDocument(updated) };
  });
}

export async function monthlyAttendanceSummary(month: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const monthPrefix = /^\d{4}-\d{2}$/.test(month) ? month : new Date().toISOString().slice(0, 7);
  const [karigars, records] = await Promise.all([
    store.database().collection<KarigarDocument>('karigars').find({ is_active: 1 }).sort({ full_name: 1 }).toArray(),
    store.database().collection<AttendanceDocument>('attendance').find({ attendance_date: { $regex: `^${monthPrefix}` } }).toArray(),
  ]);
  return {
    month: monthPrefix,
    summaries: karigars.map(karigar => {
      const rows = records.filter(record => record.karigar_id === karigar._id);
      let fullDays = 0; let halfDays = 0; let absentDays = 0; let leaveDays = 0;
      let totalEarnedPaise = 0; let fullEarnedPaise = 0; let halfEarnedPaise = 0;
      for (const row of rows) {
        totalEarnedPaise += row.earned_paise;
        if (row.status === 'PRESENT') { fullDays++; fullEarnedPaise += row.earned_paise; }
        else if (row.status === 'HALF_DAY') { halfDays++; halfEarnedPaise += row.earned_paise; }
        else if (row.status === 'ABSENT') absentDays++;
        else leaveDays++;
      }
      return { karigarId: karigar._id, karigarCode: karigar.karigar_code, fullName: karigar.full_name, paymentType: karigar.payment_type, defaultRatePaise: karigar.default_rate_paise, fullDays, halfDays, absentDays, leaveDays, totalMarkedDays: rows.length, fullEarnedPaise, halfEarnedPaise, totalEarnedPaise };
    }),
  };
}
