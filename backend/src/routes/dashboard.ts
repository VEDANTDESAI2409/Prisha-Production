import { Router } from 'express';
import { requireAdmin } from '../middleware/auth';
import { getMongoDashboard } from '../db/mongo/domains/dashboard';
import { resolveDateRange } from '../utils/dates';

const router = Router();
router.use(requireAdmin);

router.get('/', async (req, res, next) => {
  try {
    const preset = String(req.query.preset || 'month');
    const customStart = req.query.startDate ? String(req.query.startDate) : undefined;
    const customEnd = req.query.endDate ? String(req.query.endDate) : undefined;
    const range = resolveDateRange(preset, customStart, customEnd);
    const dashboard = await getMongoDashboard({ startDate: range.startDate, endDate: range.endDate });
    res.json({ ...dashboard, range });
  } catch (err) {
    next(err);
  }
});

export default router;
