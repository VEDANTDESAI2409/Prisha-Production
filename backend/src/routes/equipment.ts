import { Router } from 'express';
import { z } from 'zod';
import { createEquipment, createEquipmentCategory, listEquipment, listEquipmentCategories, listEquipmentMovements, recordEquipmentMovement, updateEquipment } from '../db/mongo/domains/equipment';
import { requireAdmin } from '../middleware/auth';

const router = Router();
router.use(requireAdmin);

router.get('/categories', async (_req, res, next) => {
  try { res.json(await listEquipmentCategories()); }
  catch (error) { next(error); }
});

router.post('/categories', async (req, res, next) => {
  try { res.status(201).json(await createEquipmentCategory(req.body)); }
  catch (error) { next(error); }
});

router.get('/', async (req, res, next) => {
  try {
    const maintenanceStatus = z.enum(['GOOD', 'NEEDS_MAINTENANCE', 'IN_REPAIR', 'RETIRED']).optional().parse(req.query.maintenanceStatus);
    res.json(await listEquipment({ search: String(req.query.search ?? ''), categoryId: String(req.query.categoryId ?? '') || undefined, maintenanceStatus }));
  } catch (error) { next(error); }
});

router.post('/', async (req, res, next) => {
  try { res.status(201).json(await createEquipment(req.body, req.admin!.id)); }
  catch (error) { next(error); }
});

router.put('/:id', async (req, res, next) => {
  try { res.json(await updateEquipment(req.params.id, req.body)); }
  catch (error) { next(error); }
});

router.get('/movements', async (req, res, next) => {
  try { res.json(await listEquipmentMovements({ equipmentId: String(req.query.equipmentId ?? '') || undefined, orderId: String(req.query.orderId ?? '') || undefined, limit: 300 })); }
  catch (error) { next(error); }
});

router.post('/movements', async (req, res, next) => {
  try { res.status(201).json(await recordEquipmentMovement({ ...req.body, adminId: req.admin!.id })); }
  catch (error) { next(error); }
});

export default router;
