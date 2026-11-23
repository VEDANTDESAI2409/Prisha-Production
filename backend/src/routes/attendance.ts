import { Router } from 'express';
import { bulkMarkAttendance, listAttendance, monthlyAttendanceSummary, updateAttendance } from '../db/mongo/domains/attendance';
import { requireAdmin } from '../middleware/auth';
import { todayIST } from '../utils/dates';

const router = Router();
router.use(requireAdmin);

router.get('/', async (req, res, next) => {
  try { res.json(await listAttendance({ date: String(req.query.date ?? '') || undefined, month: String(req.query.month ?? '') || undefined, karigarId: String(req.query.karigarId ?? '') || undefined, orderId: String(req.query.orderId ?? '') || undefined })); }
  catch (error) { next(error); }
});

router.post('/bulk', async (req, res, next) => {
  try { res.status(201).json(await bulkMarkAttendance(req.body, req.admin!.id, req.ip)); }
  catch (error) { next(error); }
});

router.put('/:id', async (req, res, next) => {
  try { res.json(await updateAttendance(req.params.id, req.body)); }
  catch (error) { next(error); }
});

router.get('/monthly-summary', async (req, res, next) => {
  try { res.json(await monthlyAttendanceSummary(String(req.query.month ?? todayIST().slice(0, 7)))); }
  catch (error) { next(error); }
});

export default router;
