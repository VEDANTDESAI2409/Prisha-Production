import { Router } from 'express';
import { z } from 'zod';
import { defaultMongoDomainStore } from '../db/mongo/domains/common';
import type { OrderDocument } from '../db/mongo/domains/models';
import { archiveMongoExpense, createMongoExpense, listMongoExpenseAudit, listMongoExpenses, updateMongoExpense } from '../db/mongo/domains/finance';
import { requireAdmin } from '../middleware/auth';
import { uploadSingleFile } from '../middleware/upload';
import { resolveDateRange } from '../utils/dates';

const router = Router();
router.use(requireAdmin);
const expenseSchema = z.object({ title: z.string().trim().min(2, 'Expense title required').max(160), category: z.string().trim().min(1, 'Category required').max(60), amountPaise: z.coerce.number().int().positive('Expense amount must be greater than zero'), expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), paymentMethod: z.string().trim().min(1).max(40), paidTo: z.string().trim().min(1, 'Paid to is required').max(120), description: z.string().trim().max(800).optional().nullable(), orderId: z.string().optional().nullable(), notes: z.string().trim().max(500).optional().nullable(), editReason: z.string().trim().max(400).optional() });

router.get('/', async (req, res, next) => {
  try {
    const range = resolveDateRange(String(req.query.preset || 'all'), req.query.startDate ? String(req.query.startDate) : undefined, req.query.endDate ? String(req.query.endDate) : undefined);
    const { expenses, totals } = await listMongoExpenses({ search: String(req.query.search || ''), category: req.query.category ? String(req.query.category) : undefined, orderId: req.query.orderId ? String(req.query.orderId) : undefined, scope: z.enum(['all', 'order', 'overhead']).catch('all').parse(String(req.query.scope || 'all')), startDate: range.startDate ?? undefined, endDate: range.endDate ?? undefined, limit: 500 });
    const ids = [...new Set(expenses.flatMap(expense => typeof expense.order_id === 'string' ? [expense.order_id] : []))];
    const orders = await defaultMongoDomainStore.database().collection<OrderDocument>('orders').find({ _id: { $in: ids } }).project({ order_code: 1, title: 1 }).toArray();
    const orderMap = new Map(orders.map(order => [String(order._id), order]));
    res.json({ expenses: expenses.map(expense => ({ ...expense, order_code: orderMap.get(String(expense.order_id))?.order_code ?? null, order_title: orderMap.get(String(expense.order_id))?.title ?? null })), totals });
  } catch (err) { next(err); }
});
router.post('/', uploadSingleFile.single('receipt'), async (req, res, next) => { try { const body = expenseSchema.parse({ ...req.body, receiptPath: req.file?.filename ?? null }); res.status(201).json(await createMongoExpense(body, req.admin!.id)); } catch (err) { next(err); } });
router.put('/:id', async (req, res, next) => { try { res.json(await updateMongoExpense(req.params.id, expenseSchema.parse(req.body), req.admin!.id)); } catch (err) { next(err); } });
router.get('/:id/audit', async (req, res, next) => { try { res.json(await listMongoExpenseAudit(req.params.id)); } catch (err) { next(err); } });
router.delete('/:id', async (req, res, next) => { try { res.json(await archiveMongoExpense(req.params.id, req.admin!.id)); } catch (err) { next(err); } });
export default router;
