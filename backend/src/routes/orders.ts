import { Router } from 'express';
import { z } from 'zod';
import { defaultMongoDomainStore, toApiDocument, writeMongoActivity } from '../db/mongo/domains/common';
import { listOrders, createOrder, getOrder, updateOrder, changeOrderStatus, duplicateOrder, createOrderAttachment, deleteOrderAttachment } from '../db/mongo/domains/orders';
import { getMongoOrderFinancials } from '../db/mongo/domains/finance';
import type { ActivityLogDocument, AdminDocument, AttendanceDocument, CustomerDocument, CustomerPaymentDocument, EquipmentDocument, EquipmentMovementDocument, ExpenseDocument, KarigarAssignmentDocument, KarigarDocument, KarigarPaymentDocument, MaterialDocument, MaterialMovementDocument, WorkTaskDocument } from '../db/mongo/domains/models';
import { requireAdmin } from '../middleware/auth';
import { uploadSingleFile, uploadSpreadsheetMemory } from '../middleware/upload';
import { deleteGridFSFileSafely, uploadValidatedFileToGridFS } from '../db/mongo/domains/files';
import { removeUploadFileIfPresent } from '../services/fileService';
import { buildXlsxBuffer, parseSpreadsheetUpload, SPREADSHEET_LIMITS } from '../services/spreadsheetService';
import { rupeesToPaise } from '../utils/currency';
import { todayIST } from '../utils/dates';

const router = Router();
router.use(requireAdmin);

function parseDailyNotes(value: string): unknown[] {
  try { const parsed: unknown = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}

export const ORDER_TYPES = ['YOUTUBE_LIVE', 'PRODUCT', 'SERVICE', 'EVENT_PRODUCTION', 'CUSTOM'] as const;
export const ORDER_SOURCES = ['YOUTUBE_LIVE', 'WHATSAPP', 'PHONE_CALL', 'DIRECT', 'INSTAGRAM', 'OTHER'] as const;
export const ORDER_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
export const ORDER_STATUSES = [
  'NEW',
  'CONFIRMED',
  'MATERIAL_PENDING',
  'ASSIGNED',
  'IN_PROGRESS',
  'READY',
  'COMPLETED',
  'DELIVERED',
  'CANCELLED',
] as const;

const orderItemSchema = z.object({
  itemName: z.string().trim().min(1, 'Item/service name required').max(160),
  description: z.string().trim().max(500).optional().nullable(),
  variant: z.string().trim().max(100).optional().nullable(),
  quantity: z.coerce.number().positive('Quantity must be positive'),
  unit: z.string().trim().min(1).max(30).default('pcs'),
  unitPricePaise: z.coerce.number().int().min(0),
});

const orderBodySchema = z.object({
  customerId: z.string().trim().optional().nullable(),
  newCustomer: z
    .object({
      fullName: z.string().trim().min(2).max(120),
      primaryMobile: z.string().trim().min(7).max(20),
      city: z.string().trim().max(80).optional().nullable(),
      address: z.string().trim().max(300).optional().nullable(),
    })
    .optional(),
  orderType: z.enum(ORDER_TYPES),
  orderCategory: z.string().trim().max(80).optional().nullable(),
  orderSource: z.enum(ORDER_SOURCES),
  orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Order date must be YYYY-MM-DD'),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Due date must be YYYY-MM-DD'),
  priority: z.enum(ORDER_PRIORITIES).default('MEDIUM'),
  status: z.enum(ORDER_STATUSES).default('NEW'),
  title: z.string().trim().min(2, 'Order title/product/service name is required').max(180),
  description: z.string().trim().max(2000).optional().nullable(),
  agreedTotalPaise: z.coerce.number().int().min(0),
  estimatedCostPaise: z.coerce.number().int().min(0).default(0),
  advanceReceivedPaise: z.coerce.number().int().min(0).optional(),
  advancePaymentMethod: z.string().trim().max(40).optional(),
  advancePaymentRef: z.string().trim().max(80).optional(),
  specialInstructions: z.string().trim().max(1500).optional().nullable(),
  internalNotes: z.string().trim().max(1500).optional().nullable(),
  // YouTube Live specific
  ytLiveSessionName: z.string().trim().max(180).optional().nullable(),
  ytLiveSessionDate: z.string().trim().max(20).optional().nullable(),
  ytLiveOrderRef: z.string().trim().max(120).optional().nullable(),
  ytProductVariant: z.string().trim().max(120).optional().nullable(),
  ytCustomerConfirmed: z.boolean().optional(),
  ytDispatchDetails: z.string().trim().max(500).optional().nullable(),
  // Event / Production specific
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

router.get('/', async (req, res, next) => {
  try {
    const sortBy = z.enum(['created_at', 'order_date', 'due_date', 'agreed_total_paise', 'order_code', 'status']).catch('created_at').parse(String(req.query.sortBy || 'created_at'));
    const sortDir = String(req.query.sortDir || 'desc').toUpperCase() === 'ASC' ? 'asc' : 'desc';
    const result = await listOrders({ search: req.query.search ? String(req.query.search) : undefined,
      status: req.query.status ? z.enum(ORDER_STATUSES).optional().catch(undefined).parse(String(req.query.status)) : undefined,
      orderType: req.query.orderType ? z.enum(ORDER_TYPES).optional().catch(undefined).parse(String(req.query.orderType)) : undefined,
      orderSource: req.query.orderSource ? z.enum(ORDER_SOURCES).optional().catch(undefined).parse(String(req.query.orderSource)) : undefined,
      customerId: req.query.customerId ? String(req.query.customerId) : undefined,
      priority: req.query.priority ? z.enum(ORDER_PRIORITIES).optional().catch(undefined).parse(String(req.query.priority)) : undefined,
      startDate: req.query.startDate ? String(req.query.startDate) : undefined, endDate: req.query.endDate ? String(req.query.endDate) : undefined,
      overdueOnly: req.query.overdueOnly === 'true', sortBy, sortDir,
      page: Math.max(1, Number(req.query.page || 1)), limit: Math.min(200, Math.max(1, Number(req.query.limit || 25))) });
    res.json(result);
  } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  try { const body = orderBodySchema.parse(req.body); const result = await createOrder(body, req.admin!.id, req.ip); res.status(201).json({ order: result?.order }); }
  catch (err) { next(err); }
});

// Order detail workspace: returns all 13 tab datasets coherently
router.get('/:id', async (req, res, next) => {
  try {
    const result = await getOrder(req.params.id);
    const order = result.order;
    const db = defaultMongoDomainStore.database();
    const orderId = String(req.params.id);
    const [materialMovements, equipmentMovements, assignments, tasks, attendance, expenses, karigarPayments, customerPayments, activityLogs, financials, allCustomerOrders, allCustomerPayments] = await Promise.all([
      db.collection<MaterialMovementDocument>('material_movements').find({ order_id: orderId }).sort({ movement_date: -1, created_at: -1 }).toArray(),
      db.collection<EquipmentMovementDocument>('equipment_movements').find({ order_id: orderId }).sort({ movement_date: -1, created_at: -1 }).toArray(),
      db.collection<KarigarAssignmentDocument>('karigar_assignments').find({ order_id: orderId }).sort({ assigned_date: -1 }).toArray(),
      db.collection<WorkTaskDocument>('work_tasks').find({ order_id: orderId }).sort({ created_at: -1 }).toArray(),
      db.collection<AttendanceDocument>('attendance').find({ order_id: orderId }).sort({ attendance_date: -1 }).toArray(),
      db.collection<ExpenseDocument>('expenses').find({ order_id: orderId, is_deleted: 0 }).sort({ expense_date: -1, created_at: -1 }).toArray(),
      db.collection<KarigarPaymentDocument>('karigar_payments').find({ order_id: orderId }).sort({ payment_date: -1, created_at: -1 }).toArray(),
      db.collection<CustomerPaymentDocument>('customer_payments').find({ order_id: orderId }).sort({ payment_date: -1, created_at: -1 }).toArray(),
      db.collection<ActivityLogDocument>('activity_logs').find({ entity_id: orderId }).sort({ created_at: -1 }).limit(60).toArray(),
      getMongoOrderFinancials(orderId),
      db.collection<import('../db/mongo/domains/models').OrderDocument>('orders').find({ customer_id: order.customer_id, is_deleted: 0 }).toArray(),
      db.collection<CustomerPaymentDocument>('customer_payments').find({ customer_id: order.customer_id, is_reversed: 0 }).toArray(),
    ]);
    const convert = <T extends { _id: string }>(rows: T[]) => rows.map(toApiDocument);
    const [materials, equipment, karigars, admins] = await Promise.all([
      db.collection<MaterialDocument>('materials').find({ _id: { $in: [...new Set(materialMovements.map(row => row.material_id))] } }).toArray(),
      db.collection<EquipmentDocument>('equipment').find({ _id: { $in: [...new Set(equipmentMovements.map(row => row.equipment_id))] } }).toArray(),
      db.collection<KarigarDocument>('karigars').find({ _id: { $in: [...new Set([...assignments.map(row => row.karigar_id), ...tasks.flatMap(row => row.karigar_id ? [row.karigar_id] : []), ...attendance.map(row => row.karigar_id), ...karigarPayments.map(row => row.karigar_id)])] } }).toArray(),
      db.collection<AdminDocument>('admins').find({ _id: { $in: [...new Set(result.statusHistory.map(row => row.changed_by_admin_id).filter((id): id is string => Boolean(id)))] } }).project({ name: 1 }).toArray(),
    ]);
    const materialById = new Map(materials.map(row => [row._id, row]));
    const equipmentById = new Map(equipment.map(row => [row._id, row]));
    const karigarById = new Map(karigars.map(row => [row._id, row]));
    const adminById = new Map(admins.map(row => [row._id, row]));
    const billedPaise = allCustomerOrders.filter(row => row.status !== 'CANCELLED').reduce((total, row) => total + row.agreed_total_paise, 0);
    const collectedPaise = allCustomerPayments.reduce((total, payment) => total + (payment.payment_kind === 'REFUND' ? -payment.amount_paise : payment.amount_paise), 0);
    const customer = result.customer ? { ...result.customer, totalBilledPaise: billedPaise, totalCollectedPaise: collectedPaise, overallOutstandingPaise: Math.max(0, billedPaise - collectedPaise) } : null;
    const attachments = (result.attachments || []).map(({ gridfs_file_id: _g, ...rest }) => rest);
    const sanitizedExpenses = convert(expenses).map(({ receipt_gridfs_file_id: _r, ...rest }) => rest);
    res.json({ ...result, attachments, customer,
      statusHistory: result.statusHistory.map(row => ({ ...row, admin_name: row.changed_by_admin_id ? adminById.get(row.changed_by_admin_id)?.name ?? null : null })),
      materialMovements: materialMovements.map(row => ({ ...toApiDocument(row), material_code: materialById.get(row.material_id)?.material_code ?? null, material_name: materialById.get(row.material_id)?.name ?? null, unit: materialById.get(row.material_id)?.unit ?? null })),
      equipmentMovements: equipmentMovements.map(row => ({ ...toApiDocument(row), equipment_code: equipmentById.get(row.equipment_id)?.equipment_code ?? null, equipment_name: equipmentById.get(row.equipment_id)?.name ?? null, tracking_mode: equipmentById.get(row.equipment_id)?.tracking_mode ?? null })),
      assignments: assignments.map(row => ({ ...toApiDocument(row), karigar_code: karigarById.get(row.karigar_id)?.karigar_code ?? null, karigar_name: karigarById.get(row.karigar_id)?.full_name ?? null, karigar_mobile: karigarById.get(row.karigar_id)?.mobile ?? null, work_category: karigarById.get(row.karigar_id)?.work_category ?? null })),
      tasks: tasks.map(row => ({ ...toApiDocument(row), dailyNotes: parseDailyNotes(row.daily_notes_json), karigar_name: row.karigar_id ? karigarById.get(row.karigar_id)?.full_name ?? null : null })),
      attendance: attendance.map(row => ({ ...toApiDocument(row), karigar_code: karigarById.get(row.karigar_id)?.karigar_code ?? null, karigar_name: karigarById.get(row.karigar_id)?.full_name ?? null })),
      expenses: sanitizedExpenses,
      karigarPayments: karigarPayments.map(row => ({ ...toApiDocument(row), karigar_code: karigarById.get(row.karigar_id)?.karigar_code ?? null, karigar_name: karigarById.get(row.karigar_id)?.full_name ?? null })),
      customerPayments: convert(customerPayments), activityLogs: convert(activityLogs), financials });
  } catch (err) { next(err); }
});

router.put('/:id', async (req, res, next) => {
  try { res.json(await updateOrder(req.params.id, orderBodySchema.parse(req.body), req.admin!.id, req.ip)); }
  catch (err) { next(err); }
});

router.post('/:id/status', async (req, res, next) => {
  try { res.json(await changeOrderStatus(req.params.id, req.body, req.admin!.id, req.ip)); }
  catch (err) { next(err); }
});

router.post('/:id/duplicate', async (req, res, next) => {
  try { const result = await duplicateOrder(req.params.id, req.admin!.id); res.status(201).json({ order: result?.order }); }
  catch (err) { next(err); }
});

router.post('/:id/attachments', uploadSingleFile.single('file'), async (req, res, next) => {
  let uploadedFileId: string | null = null;
  try {
    if (!req.file) return res.status(400).json({ error: 'File is required' });
    const stored = await uploadValidatedFileToGridFS({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      entityType: 'ORDER_ATTACHMENT',
      entityId: String(req.params.id),
      adminId: req.admin!.id,
    });
    uploadedFileId = stored.fileId;
    const result = await createOrderAttachment(
      String(req.params.id),
      {
        fileName: stored.fileName,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        storagePath: stored.storagePath,
        gridfsFileId: stored.fileId,
        sha256: stored.sha256,
        note: String(req.body.note || '') || null,
      },
      req.admin!.id
    );
    const { gridfs_file_id: _internalId, ...publicAttachment } = result.attachment;
    res.status(201).json({ attachment: publicAttachment });
  } catch (err) {
    if (uploadedFileId) {
      await deleteGridFSFileSafely({ fileId: uploadedFileId }).catch(() => {});
    }
    next(err);
  }
});

router.delete('/:id/attachments/:attId', async (req, res, next) => {
  try {
    const result = await deleteOrderAttachment(req.params.id, req.params.attId, req.admin!.id);
    const storagePath = result.attachment.storage_path;
    const gridfsFileId = result.attachment.gridfs_file_id;
    const deletedFromGridFS = await deleteGridFSFileSafely({ fileId: gridfsFileId, filename: storagePath });
    const cleanup = !deletedFromGridFS && storagePath
      ? removeUploadFileIfPresent(storagePath)
      : { removed: deletedFromGridFS, missing: !deletedFromGridFS, rejectedUnsafePath: false };
    res.json({ ok: true, fileRemoved: cleanup.removed, fileMissing: cleanup.missing, rejectedUnsafePath: cleanup.rejectedUnsafePath });
  } catch (err) { next(err); }
});

// ==================== EXCEL / CSV IMPORT ====================

router.get('/import/template', async (_req, res, next) => {
  try {
    const buffer = buildXlsxBuffer([
      {
        sheetName: 'Orders Import',
        columns: [
          { header: 'Customer Name', width: 22 },
          { header: 'Mobile', width: 16 },
          { header: 'Order Type', width: 18 },
          { header: 'Order Source', width: 16 },
          { header: 'Title', width: 32 },
          { header: 'Order Date', width: 14 },
          { header: 'Due Date', width: 14 },
          { header: 'Total Amount INR', width: 16 },
          { header: 'Advance INR', width: 14 },
          { header: 'Priority', width: 12 },
          { header: 'Live Session Name', width: 24 },
          { header: 'Event Venue', width: 24 },
          { header: 'Notes', width: 26 },
        ],
        rows: [
          [
            'Kiran Desai',
            '9876543210',
            'YOUTUBE_LIVE',
            'YOUTUBE_LIVE',
            'Studio Ring Light 18-inch',
            todayIST(),
            todayIST(),
            4500,
            1500,
            'HIGH',
            'Friday Live Stream #14',
            '',
            'Courier dispatch after confirmation',
          ],
          [
            'Shreeji Banquets',
            '9825123456',
            'EVENT_PRODUCTION',
            'WHATSAPP',
            'Corporate Annual Sound & Stage',
            todayIST(),
            todayIST(),
            45000,
            15000,
            'URGENT',
            '',
            'SG Highway Convention Hall',
            '4 mics + truss lighting',
          ],
        ],
      },
    ]);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="prisha-orders-import-template.xlsx"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

router.post('/import/parse', uploadSpreadsheetMemory.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Spreadsheet (.xlsx or .csv) file is required' });
    const parsed = await parseSpreadsheetUpload(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype
    );
    res.json(parsed);
  } catch (err) {
    next(err);
  }
});

function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const importCommitRowSchema = z.object({
  rowNumber: z.coerce.number().int().positive(),
  customerName: z.string().trim().min(2, 'Customer name required').max(160),
  mobile: z.string().trim().min(7, 'Valid mobile required').max(30),
  orderType: z.string().trim().default('PRODUCT'),
  orderSource: z.string().trim().default('DIRECT'),
  title: z.string().trim().min(2, 'Product/service title required').max(200),
  orderDate: z.string().refine(isValidCalendarDate, 'Order date must be a valid YYYY-MM-DD calendar date'),
  dueDate: z.string().refine(isValidCalendarDate, 'Due date must be a valid YYYY-MM-DD calendar date'),
  totalAmountInr: z.union([z.number(), z.string()]),
  advanceInr: z.union([z.number(), z.string()]).optional(),
  priority: z.string().trim().optional(),
  ytLiveSessionName: z.string().trim().max(200).optional(),
  eventVenue: z.string().trim().max(240).optional(),
  notes: z.string().trim().max(1000).optional(),
});

function normalizeOrderType(raw: string): (typeof ORDER_TYPES)[number] | null {
  const s = raw.toUpperCase().replace(/[^A-Z]/g, '_');
  if (s.includes('YOUTUBE') || s.includes('LIVE')) return 'YOUTUBE_LIVE';
  if (s.includes('EVENT') || s.includes('PRODUCTION')) return 'EVENT_PRODUCTION';
  if (s.includes('SERVICE') || s.includes('WORK')) return 'SERVICE';
  if (s.includes('CUSTOM')) return 'CUSTOM';
  if (s.includes('PRODUCT')) return 'PRODUCT';
  return null;
}

function normalizeOrderSource(raw: string): (typeof ORDER_SOURCES)[number] {
  const s = raw.toUpperCase();
  if (s.includes('YOUTUBE')) return 'YOUTUBE_LIVE';
  if (s.includes('WHATSAPP')) return 'WHATSAPP';
  if (s.includes('PHONE') || s.includes('CALL')) return 'PHONE_CALL';
  if (s.includes('INSTA')) return 'INSTAGRAM';
  if (s.includes('DIRECT')) return 'DIRECT';
  return 'OTHER';
}

router.post('/import/validate', async (req, res, next) => {
  try {
    const rawRows = z.array(z.record(z.string(), z.unknown())).max(SPREADSHEET_LIMITS.maxRows).parse(req.body.rows || []);
    const results = [];

    for (const r of rawRows) {
      const errors: string[] = [];
      const parsed = importCommitRowSchema.safeParse(r);
      if (!parsed.success) {
        errors.push(...parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`));
      }

      const oType = normalizeOrderType(String(r.orderType || 'PRODUCT'));
      if (!oType) errors.push(`Invalid order type "${r.orderType}"`);

      let totalPaise = 0;
      let advancePaise = 0;
      try {
        totalPaise = rupeesToPaise(parsed.success ? parsed.data.totalAmountInr : undefined);
        if (totalPaise < 0) errors.push('Total amount cannot be negative');
      } catch {
        errors.push('Invalid total amount');
      }
      try {
        advancePaise = parsed.success && parsed.data.advanceInr ? rupeesToPaise(parsed.data.advanceInr) : 0;
        if (advancePaise < 0) errors.push('Advance cannot be negative');
      } catch {
        errors.push('Invalid advance amount');
      }

      const mobClean = String(r.mobile || '').replace(/\s+/g, '');
      const dup = await defaultMongoDomainStore.database().collection('orders').findOne({ is_deleted: 0, customer_mobile_snapshot: mobClean, title: new RegExp(`^${String(r.title || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), order_date: String(r.orderDate || '') }, { projection: { order_code: 1 } });

      results.push({
        rowNumber: r.rowNumber,
        valid: errors.length === 0,
        isDuplicate: Boolean(dup),
        duplicateOrderCode: dup?.order_code || null,
        errors,
        normalized: {
          ...r,
          orderType: oType || 'PRODUCT',
          orderSource: normalizeOrderSource(String(r.orderSource || 'DIRECT')),
          totalPaise,
          advancePaise,
        },
      });
    }

    res.json({ results });
  } catch (err) {
    next(err);
  }
});

router.post('/import/commit', async (req, res, next) => {
  try {
    const rows = z.array(z.record(z.string(), z.unknown())).max(SPREADSHEET_LIMITS.maxRows).parse(req.body.rows || []);
    const skipDuplicates = req.body.skipDuplicates !== false;

    const imported: Array<{ rowNumber: unknown; orderId: string | undefined; orderCode: string | undefined }> = [];
    const failed: Array<{ rowNumber: unknown; reason: string }> = [];

    for (const r of rows) {
      const parsed = importCommitRowSchema.safeParse(r);
      const oType = normalizeOrderType(String(r.orderType || 'PRODUCT'));
      if (!parsed.success || !oType) {
        failed.push({
          rowNumber: r.rowNumber,
          reason: parsed.success ? `Invalid orderType: ${r.orderType}` : parsed.error.issues.map(i => i.message).join('; '),
        });
        continue;
      }

      let totalPaise = 0;
      let advancePaise = 0;
      try {
        totalPaise = rupeesToPaise(parsed.data.totalAmountInr);
        advancePaise = parsed.data.advanceInr ? rupeesToPaise(parsed.data.advanceInr) : 0;
        if (totalPaise < 0 || advancePaise < 0) throw new Error('Negative currency value');
      } catch (e: unknown) {
        failed.push({ rowNumber: r.rowNumber, reason: e instanceof Error ? e.message : 'Invalid amount' });
        continue;
      }

      const mobClean = parsed.data.mobile.replace(/\s+/g, '');
      if (skipDuplicates) {
        const dup = await defaultMongoDomainStore.database().collection('orders').findOne({ is_deleted: 0, customer_mobile_snapshot: mobClean, title: new RegExp(`^${parsed.data.title.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), order_date: parsed.data.orderDate }, { projection: { order_code: 1 } });
        if (dup) {
          failed.push({ rowNumber: r.rowNumber, reason: `Duplicate of existing order ${dup.order_code}` });
          continue;
        }
      }

      const oSource = normalizeOrderSource(parsed.data.orderSource);
      const rawPriority = String(parsed.data.priority || 'MEDIUM').toUpperCase();
      const parsedPriority = z.enum(ORDER_PRIORITIES).safeParse(rawPriority);
      const priority = parsedPriority.success ? parsedPriority.data : 'MEDIUM';

      try {
        const created = await createOrder({ customerId: null,
          newCustomer: { fullName: parsed.data.customerName, primaryMobile: mobClean },
          orderType: oType, orderCategory: null, orderSource: normalizeOrderSource(parsed.data.orderSource),
          orderDate: parsed.data.orderDate, dueDate: parsed.data.dueDate, priority, status: 'NEW',
          title: parsed.data.title, description: null, agreedTotalPaise: totalPaise, estimatedCostPaise: 0,
          advanceReceivedPaise: advancePaise, advancePaymentMethod: 'Cash', advancePaymentRef: null,
          specialInstructions: parsed.data.notes || null, internalNotes: null,
          ytLiveSessionName: parsed.data.ytLiveSessionName || null, eventVenue: parsed.data.eventVenue || null,
          items: [{ itemName: parsed.data.title, quantity: 1, unit: 'pcs', unitPricePaise: totalPaise }] }, req.admin!.id, req.ip);
        imported.push({ rowNumber: r.rowNumber, orderId: created?.order.id, orderCode: created?.order.order_code });
      } catch (error) {
        failed.push({ rowNumber: r.rowNumber, reason: error instanceof Error ? error.message : 'Unable to create order' });
      }
    }

    await writeMongoActivity(defaultMongoDomainStore, { adminId: req.admin!.id, action: 'ORDERS_IMPORTED', entityType: 'ORDER', summary: `Imported ${imported.length} order(s) via Excel/CSV (${failed.length} skipped/failed)`, ipAddress: req.ip });

    res.json({
      importedCount: imported.length,
      failedCount: failed.length,
      imported,
      failed,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
