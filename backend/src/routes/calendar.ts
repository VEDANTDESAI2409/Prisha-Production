import { Router } from 'express';
import { createCalendarEvent, deleteCalendarEvent, listCalendarEvents, updateCalendarEvent } from '../db/mongo/domains/calendar';
import { requireAdmin } from '../middleware/auth';

const router = Router();
router.use(requireAdmin);

router.get('/', async (req, res, next) => {
  try {
    res.json(await listCalendarEvents({ start: String(req.query.start ?? '') || undefined, end: String(req.query.end ?? '') || undefined, orderType: String(req.query.orderType ?? '') || undefined, status: String(req.query.status ?? '') || undefined }));
  } catch (error) { next(error); }
});

router.post('/events', async (req, res, next) => {
  try { res.status(201).json(await createCalendarEvent(req.body, req.admin!.id)); }
  catch (error) { next(error); }
});

router.put('/events/:id', async (req, res, next) => {
  try { res.json(await updateCalendarEvent(req.params.id, req.body)); }
  catch (error) { next(error); }
});

router.delete('/events/:id', async (req, res, next) => {
  try { res.json(await deleteCalendarEvent(req.params.id)); }
  catch (error) { next(error); }
});

export default router;
