import { Router } from 'express';
import { z } from 'zod';
import { listMongoCustomerPayments, createMongoCustomerPayment, reverseMongoCustomerPayment, listMongoKarigarPayments, createMongoKarigarPayment, reverseMongoKarigarPayment } from '../db/mongo/domains/finance';
import { defaultMongoDomainStore } from '../db/mongo/domains/common';
import { requireAdmin } from '../middleware/auth';

const router = Router();
router.use(requireAdmin);
const customerPaymentSchema = z.object({ orderId: z.string().min(1), paymentKind: z.enum(['ADVANCE', 'PARTIAL', 'FINAL', 'REFUND']).default('PARTIAL'), amountPaise: z.coerce.number().int().positive('Amount must be greater than zero'), paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), paymentMethod: z.string().trim().min(1).max(40), transactionRef: z.string().trim().max(120).optional().nullable(), idempotencyKey: z.string().trim().max(120).optional().nullable(), notes: z.string().trim().max(500).optional().nullable() });
const karigarPaymentSchema = z.object({ karigarId: z.string().min(1), orderId: z.string().optional().nullable(), paymentKind: z.enum(['ADVANCE', 'PARTIAL', 'FULL', 'ADJUSTMENT']).default('PARTIAL'), amountPaise: z.coerce.number().int().positive('Payout amount must be greater than zero'), paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), paymentMethod: z.string().trim().min(1).max(40), referenceNumber: z.string().trim().max(120).optional().nullable(), idempotencyKey: z.string().trim().max(120).optional().nullable(), notes: z.string().trim().max(500).optional().nullable() });

router.get('/customer', async (req, res, next) => {
  try {
    const result = await listMongoCustomerPayments({ orderId: req.query.orderId ? String(req.query.orderId) : undefined, customerId: req.query.customerId ? String(req.query.customerId) : undefined, startDate: req.query.startDate ? String(req.query.startDate) : undefined, endDate: req.query.endDate ? String(req.query.endDate) : undefined });
    const pendingOrders = await defaultMongoDomainStore.database().collection('orders').aggregate<{ order_id: string; order_code: string; title: string; status: string; due_date: string; customer_id: string; customer_name_snapshot: string; customer_mobile_snapshot: string; agreed_total_paise: number; received_paise: number }>([
      { $match: { is_deleted: 0, status: { $ne: 'CANCELLED' } } },
      { $lookup: { from: 'customer_payments', let: { orderId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$order_id', '$$orderId'] }, { $eq: ['$is_reversed', 0] }] } } }, { $group: { _id: null, received: { $sum: { $multiply: ['$amount_paise', { $cond: [{ $eq: ['$payment_kind', 'REFUND'] }, -1, 1] }] } } } }], as: 'payments' } },
      { $set: { received_paise: { $ifNull: [{ $first: '$payments.received' }, 0] } } }, { $match: { $expr: { $gt: ['$agreed_total_paise', '$received_paise'] } } }, { $sort: { due_date: 1 } },
      { $project: { _id: 0, order_id: '$_id', order_code: 1, title: 1, status: 1, due_date: 1, customer_id: 1, customer_name_snapshot: 1, customer_mobile_snapshot: 1, agreed_total_paise: 1, received_paise: 1 } },
    ]).toArray();
    res.json({ ...result, pendingOrders: pendingOrders.map(row => ({ ...row, pending_paise: Number(row.agreed_total_paise) - Number(row.received_paise) })) });
  } catch (err) { next(err); }
});
router.post('/customer', async (req, res, next) => { try { const payment = await createMongoCustomerPayment(customerPaymentSchema.parse(req.body), req.admin!.id); res.status(payment.deduplicated ? 200 : 201).json(payment); } catch (err) { next(err); } });
router.post('/customer/:id/reverse', async (req, res, next) => { try { const { reason } = z.object({ reason: z.string().trim().min(3, 'Reversal reason required').max(400) }).parse(req.body); res.json(await reverseMongoCustomerPayment(req.params.id, reason, req.admin!.id)); } catch (err) { next(err); } });

router.get('/karigar', async (req, res, next) => { try { res.json(await listMongoKarigarPayments({ karigarId: req.query.karigarId ? String(req.query.karigarId) : undefined, orderId: req.query.orderId ? String(req.query.orderId) : undefined })); } catch (err) { next(err); } });
router.post('/karigar', async (req, res, next) => { try { const payout = await createMongoKarigarPayment(karigarPaymentSchema.parse(req.body), req.admin!.id); res.status(payout.deduplicated ? 200 : 201).json(payout); } catch (err) { next(err); } });
router.post('/karigar/:id/reverse', async (req, res, next) => { try { const { reason } = z.object({ reason: z.string().trim().min(3, 'Reversal reason required').max(400) }).parse(req.body); res.json(await reverseMongoKarigarPayment(req.params.id, reason, req.admin!.id)); } catch (err) { next(err); } });
export default router;
