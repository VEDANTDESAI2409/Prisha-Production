import { Router } from 'express';
import { z } from 'zod';
import { createWorkTask, deleteWorkTask, listWorkTasks, updateWorkTask } from '../db/mongo/domains/tasks';
import { requireAdmin } from '../middleware/auth';

const router = Router();
router.use(requireAdmin);

router.get('/', async (req, res, next) => {
  try {
    const status = z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'BLOCKED']).optional().parse(req.query.status);
    res.json(await listWorkTasks({ orderId: String(req.query.orderId ?? '') || undefined, karigarId: String(req.query.karigarId ?? '') || undefined, status }));
  } catch (error) { next(error); }
});

router.post('/', async (req, res, next) => {
  try { res.status(201).json(await createWorkTask(req.body, req.admin!.id, req.ip)); }
  catch (error) { next(error); }
});

router.put('/:id', async (req, res, next) => {
  try { res.json(await updateWorkTask(req.params.id, req.body, req.admin!.id, req.ip)); }
  catch (error) { next(error); }
});

router.delete('/:id', async (req, res, next) => {
  try { res.json(await deleteWorkTask(req.params.id)); }
  catch (error) { next(error); }
});

export default router;
