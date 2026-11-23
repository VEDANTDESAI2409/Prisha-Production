import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin } from '../middleware/auth';
import { getBusinessSettings, updateBusinessSettings } from '../db/mongo/domains/settings';

const router = Router();
router.use(requireAdmin);

const settingsUpdateSchema = z.object({
  businessName: z.string().trim().min(2).max(120),
  tagline: z.string().trim().min(2).max(200),
  logoDataUrl: z.string().max(2_000_000).optional().nullable(),
  timezone: z.string().trim().min(2).max(60).default('Asia/Kolkata'),
  currencyCode: z.string().trim().min(3).max(6).default('INR'),
  defaultDailyWagePaise: z.coerce.number().int().min(0),
  halfDayMultiplierBps: z.coerce.number().int().min(0).max(10000),
  orderCategories: z.array(z.string().trim().min(1)).min(1),
  productCategories: z.array(z.string().trim().min(1)).min(1),
  serviceCategories: z.array(z.string().trim().min(1)).min(1),
  materialCategories: z.array(z.string().trim().min(1)).min(1),
  expenseCategories: z.array(z.string().trim().min(1)).min(1),
  paymentMethods: z.array(z.string().trim().min(1)).min(1),
  units: z.array(z.string().trim().min(1)).min(1),
  notificationPrefs: z.object({
    reminderTwoDaysBefore: z.boolean(),
    reminderOnDeadlineDay: z.boolean(),
    overdueOrderAlerts: z.boolean(),
    lowStockAlerts: z.boolean(),
    pendingSalaryAlerts: z.boolean(),
    pendingCustomerPaymentAlerts: z.boolean(),
    upcomingEventAlerts: z.boolean(),
    pushEnabled: z.boolean().optional(),
  }),
});

router.get('/', async (_req, res, next) => {
  try {
    res.json({ settings: await getBusinessSettings() });
  } catch (err) {
    next(err);
  }
});

router.put('/', async (req, res, next) => {
  try {
    const body = settingsUpdateSchema.parse(req.body);
    const result = await updateBusinessSettings(body, req.admin!.id);
    res.json({ settings: result.settings });
  } catch (err) {
    next(err);
  }
});

export default router;
