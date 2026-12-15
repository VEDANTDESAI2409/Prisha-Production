import { Router } from 'express';
import { z } from 'zod';
import { defaultMongoDomainStore, MongoDomainError } from '../db/mongo/domains/common';
import type { ExpenseDocument, OrderDocument } from '../db/mongo/domains/models';
import { deleteGridFSFileSafely, uploadValidatedFileToGridFS } from '../db/mongo/domains/files';
import { archiveMongoExpense, createMongoExpense, listMongoExpenseAudit, listMongoExpenses, updateMongoExpense } from '../db/mongo/domains/finance';
import { requireAdmin } from '../middleware/auth';
import { uploadSingleFile } from '../middleware/upload';
import { resolveDateRange } from '../utils/dates';

const router = Router();
router.use(requireAdmin);
const emptyToNull = (val: unknown) => (val === '' ? null : val);
const expenseClientSchema = z.object({
  title: z.string().trim().min(2, 'Expense title required').max(160),
  category: z.string().trim().min(1, 'Category required').max(60),
  amountPaise: z.coerce.number().int().positive('Expense amount must be greater than zero'),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  paymentMethod: z.string().trim().min(1).max(40),
  paidTo: z.string().trim().min(1, 'Paid to is required').max(120),
  description: z.preprocess(emptyToNull, z.string().trim().max(800).optional().nullable()),
  orderId: z.preprocess(emptyToNull, z.string().optional().nullable()),
  notes: z.preprocess(emptyToNull, z.string().trim().max(500).optional().nullable()),
  removeReceipt: z.preprocess(value => (value === 'true' ? true : value === 'false' ? false : value), z.boolean()).optional(),
  editReason: z.string().trim().max(400).optional(),
});

function assertNoInjectedReceiptFields(rawBody: unknown): void {
  if (!rawBody || typeof rawBody !== 'object') return;
  const body = rawBody as Record<string, unknown>;
  if (
    'receiptPath' in body ||
    'receiptGridfsFileId' in body ||
    'receipt_path' in body ||
    'receipt_gridfs_file_id' in body
  ) {
    throw new MongoDomainError('Receipt storage references cannot be supplied directly; upload a receipt file instead.', 400, 'validation');
  }
}

function sanitizeExpenseResponse<T extends Record<string, unknown>>(expense: T): Omit<T, 'receipt_gridfs_file_id'> {
  const { receipt_gridfs_file_id: _internalId, ...rest } = expense;
  return rest;
}

router.get('/', async (req, res, next) => {
  try {
    const range = resolveDateRange(String(req.query.preset || 'all'), req.query.startDate ? String(req.query.startDate) : undefined, req.query.endDate ? String(req.query.endDate) : undefined);
    const { expenses, totals } = await listMongoExpenses({
      search: String(req.query.search || ''),
      category: req.query.category ? String(req.query.category) : undefined,
      orderId: req.query.orderId ? String(req.query.orderId) : undefined,
      scope: z.enum(['all', 'order', 'overhead']).catch('all').parse(String(req.query.scope || 'all')),
      startDate: range.startDate ?? undefined,
      endDate: range.endDate ?? undefined,
      limit: 500,
    });
    const ids = [...new Set(expenses.flatMap(expense => typeof expense.order_id === 'string' ? [expense.order_id] : []))];
    const orders = await defaultMongoDomainStore.database().collection<OrderDocument>('orders').find({ _id: { $in: ids } }).project({ order_code: 1, title: 1 }).toArray();
    const orderMap = new Map(orders.map(order => [String(order._id), order]));
    res.json({
      expenses: expenses.map(expense => ({
        ...sanitizeExpenseResponse(expense),
        order_code: orderMap.get(String(expense.order_id))?.order_code ?? null,
        order_title: orderMap.get(String(expense.order_id))?.title ?? null,
      })),
      totals,
    });
  } catch (err) { next(err); }
});

router.post('/', uploadSingleFile.single('receipt'), async (req, res, next) => {
  let uploadedFileId: string | null = null;
  try {
    assertNoInjectedReceiptFields(req.body);
    const clientBody = expenseClientSchema.parse(req.body);
    if (clientBody.removeReceipt) {
      throw new MongoDomainError('removeReceipt cannot be set when creating an expense.', 400, 'validation');
    }

    let receiptPath: string | null = null;
    let receiptGridfsFileId: string | null = null;
    if (req.file) {
      const stored = await uploadValidatedFileToGridFS({
        buffer: req.file.buffer,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        entityType: 'EXPENSE_RECEIPT',
        adminId: req.admin!.id,
      });
      uploadedFileId = stored.fileId;
      receiptPath = stored.storagePath;
      receiptGridfsFileId = stored.fileId;
    }

    const created = await createMongoExpense(
      { ...clientBody, receiptPath, receiptGridfsFileId },
      req.admin!.id
    );
    res.status(201).json({ expense: sanitizeExpenseResponse(created.expense) });
  } catch (err) {
    if (uploadedFileId) {
      await deleteGridFSFileSafely({ fileId: uploadedFileId }).catch(() => {});
    }
    next(err);
  }
});

router.put('/:id', uploadSingleFile.single('receipt'), async (req, res, next) => {
  let uploadedFileId: string | null = null;
  try {
    assertNoInjectedReceiptFields(req.body);
    const clientBody = expenseClientSchema.parse(req.body);
    if (req.file && clientBody.removeReceipt) {
      throw new MongoDomainError('Cannot simultaneously upload and remove a receipt.', 400, 'validation');
    }

    const expenseId = String(req.params.id);
    if (req.file) {
      const existing = await defaultMongoDomainStore.database().collection<ExpenseDocument>('expenses').findOne({ _id: expenseId, is_deleted: 0 }, { projection: { _id: 1 } });
      if (!existing) {
        throw new MongoDomainError('Expense not found.', 404, 'not_found');
      }
    }

    let receiptPath: string | undefined;
    let receiptGridfsFileId: string | undefined;
    if (req.file) {
      const stored = await uploadValidatedFileToGridFS({
        buffer: req.file.buffer,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        entityType: 'EXPENSE_RECEIPT',
        entityId: expenseId,
        adminId: req.admin!.id,
      });
      uploadedFileId = stored.fileId;
      receiptPath = stored.storagePath;
      receiptGridfsFileId = stored.fileId;
    }

    const updated = await updateMongoExpense(
      expenseId,
      {
        ...clientBody,
        ...(receiptPath !== undefined ? { receiptPath, receiptGridfsFileId } : {}),
      },
      req.admin!.id
    );
    res.json({ expense: sanitizeExpenseResponse(updated.expense) });
  } catch (err) {
    if (uploadedFileId) {
      await deleteGridFSFileSafely({ fileId: uploadedFileId }).catch(() => {});
    }
    next(err);
  }
});

router.get('/:id/audit', async (req, res, next) => { try { res.json(await listMongoExpenseAudit(req.params.id)); } catch (err) { next(err); } });
router.delete('/:id', async (req, res, next) => { try { res.json(await archiveMongoExpense(req.params.id, req.admin!.id)); } catch (err) { next(err); } });
export default router;
