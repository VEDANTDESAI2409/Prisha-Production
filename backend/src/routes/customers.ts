import { Router } from 'express';
import { z } from 'zod';
import { createCustomer, getCustomer, listCustomers, setCustomerActive, updateCustomer } from '../db/mongo/domains/customers';
import { requireAdmin } from '../middleware/auth';

const router = Router();
router.use(requireAdmin);

router.get('/', async (req, res, next) => {
  try {
    const status = z.enum(['active', 'inactive', 'all']).catch('active').parse(req.query.status);
    const result = await listCustomers({ status, search: String(req.query.search ?? ''), limit: 200 });
    res.json({ customers: result.customers });
  } catch (error) { next(error); }
});

router.post('/', async (req, res, next) => {
  try {
    res.status(201).json(await createCustomer(req.body, req.admin!.id));
  } catch (error) { next(error); }
});

router.get('/:id', async (req, res, next) => {
  try { res.json(await getCustomer(req.params.id)); }
  catch (error) { next(error); }
});

router.put('/:id', async (req, res, next) => {
  try { res.json(await updateCustomer(req.params.id, req.body, req.admin!.id)); }
  catch (error) { next(error); }
});

router.patch('/:id/status', async (req, res, next) => {
  try {
    const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
    res.json(await setCustomerActive(req.params.id, isActive, req.admin!.id));
  } catch (error) { next(error); }
});

export default router;
