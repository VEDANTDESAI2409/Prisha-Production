import { Router } from 'express';
import { z } from 'zod';
import { listMaterials, createMaterial, updateMaterial, listMaterialMovements, recordMaterialMovement } from '../db/mongo/domains/materials';
import { requireAdmin } from '../middleware/auth';

const router = Router();
router.use(requireAdmin);

router.get('/', async (req, res, next) => {
  try {
    res.json(await listMaterials({ search: String(req.query.search ?? ''), category: String(req.query.category ?? ''), lowStockOnly: req.query.lowStockOnly === 'true' }));
  } catch (error) { next(error); }
});

router.post('/', async (req, res, next) => {
  try { res.status(201).json(await createMaterial(req.body, { id: req.admin!.id, name: req.admin!.name })); }
  catch (error) { next(error); }
});

router.put('/:id', async (req, res, next) => {
  try { res.json(await updateMaterial(req.params.id, req.body)); }
  catch (error) { next(error); }
});

router.get('/movements', async (req, res, next) => {
  try {
    const movementType = z.enum(['STOCK_IN', 'ISSUED', 'CONSUMED', 'RETURNED_UNUSED', 'DAMAGED', 'LOST']).optional().parse(req.query.movementType);
    const movements = await listMaterialMovements({ materialId: String(req.query.materialId ?? '') || undefined, orderId: String(req.query.orderId ?? '') || undefined, movementType, limit: 300 });
    res.json(movements);
  } catch (error) { next(error); }
});

router.post('/movements', async (req, res, next) => {
  try { res.status(201).json(await recordMaterialMovement({ ...req.body, adminId: req.admin!.id })); }
  catch (error) { next(error); }
});

export default router;
