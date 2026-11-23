import { Router } from 'express';
import { z } from 'zod';
import { getMongoKarigarFinancialSummary } from '../db/mongo/domains/finance';
import { createKarigar, getKarigar, listKarigars, setKarigarActive, updateKarigar } from '../db/mongo/domains/karigars';
import { createKarigarAssignments, updateKarigarAssignment } from '../db/mongo/domains/assignments';
import { requireAdmin } from '../middleware/auth';

const router = Router();
router.use(requireAdmin);

router.get('/', async (req, res, next) => {
  try {
    const status = z.enum(['active', 'inactive', 'all']).catch('active').parse(req.query.status);
    const paymentType = z.enum(['DAILY_WAGE', 'FIXED_PER_ORDER', 'CUSTOM']).optional().parse(req.query.paymentType);
    const result = await listKarigars({ status, paymentType, search: String(req.query.search ?? ''), limit: 200 });
    const karigars = await Promise.all(result.karigars.map(async karigar => ({ ...karigar, financials: await getMongoKarigarFinancialSummary(karigar.id) })));
    res.json({ karigars });
  } catch (error) { next(error); }
});

router.post('/', async (req, res, next) => {
  try { res.status(201).json(await createKarigar(req.body, req.admin!.id)); }
  catch (error) { next(error); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const details = await getKarigar(req.params.id);
    const financials = await getMongoKarigarFinancialSummary(req.params.id);
    res.json({ ...details, financials });
  } catch (error) { next(error); }
});

router.put('/:id', async (req, res, next) => {
  try { res.json(await updateKarigar(req.params.id, req.body, req.admin!.id)); }
  catch (error) { next(error); }
});

router.patch('/:id/status', async (req, res, next) => {
  try {
    const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
    res.json(await setKarigarActive(req.params.id, isActive, req.admin!.id));
  } catch (error) { next(error); }
});

router.post('/assignments', async (req, res, next) => {
  try {
    const result = await createKarigarAssignments(req.body, req.admin!.id, req.ip);
    res.status(201).json(result);
  } catch (error) { next(error); }
});

router.put('/assignments/:id', async (req, res, next) => {
  try { res.json(await updateKarigarAssignment(req.params.id, req.body, req.admin!.id, req.ip)); }
  catch (error) { next(error); }
});

export default router;
