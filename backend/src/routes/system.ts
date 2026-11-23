import fs from 'node:fs';
import { Router } from 'express';
import { env } from '../config/env';
import { defaultMongoDomainStore, writeMongoActivity } from '../db/mongo/domains/common';
import { exportMongoBackup, restoreMongoBackup } from '../db/mongo/domains/backup';
import { clearMongoDemoData, getMongoDemoStats, seedMongoDemoData } from '../db/mongo/domains/demo';
import { getMongoSystemHealth } from '../db/mongo/domains/system';
import type { CustomerDocument, EquipmentDocument, KarigarDocument, MaterialDocument, OrderDocument } from '../db/mongo/domains/models';
import { requireAdmin } from '../middleware/auth';
import { resolveUploadFilePath } from '../services/fileService';
import { todayIST } from '../utils/dates';

const router = Router();
router.get('/health', async (_req, res) => {
  try {
    const db = await getMongoSystemHealth();
    const ok = db.status === 'healthy';
    res.status(ok ? 200 : 503).json({ status: ok ? 'healthy' : 'degraded', service: 'Prisha Production API', timezone: env.tz, timestamp: new Date().toISOString(), database: db.database, integrations: { smtpEmailRecovery: env.smtp.isConfigured ? 'configured' : 'not_configured', firebaseCloudMessaging: env.fcm.isConfigured ? 'configured' : 'not_configured' } });
  } catch { res.status(503).json({ status: 'degraded', service: 'Prisha Production API', timezone: env.tz, timestamp: new Date().toISOString(), database: { ok: false }, integrations: { smtpEmailRecovery: env.smtp.isConfigured ? 'configured' : 'not_configured', firebaseCloudMessaging: env.fcm.isConfigured ? 'configured' : 'not_configured' } }); }
});
router.use(requireAdmin);
router.get('/search', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ orders: [], customers: [], karigars: [], materials: [], equipment: [] });
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); const db = defaultMongoDomainStore.database();
    const [orders, customers, karigars, materials, equipment] = await Promise.all([
      db.collection<OrderDocument>('orders').find({ is_deleted: 0, $or: [{ order_code: rx }, { title: rx }, { customer_name_snapshot: rx }, { customer_mobile_snapshot: rx }] }).project({ order_code: 1, title: 1, order_type: 1, status: 1, customer_name_snapshot: 1, due_date: 1, agreed_total_paise: 1 }).limit(6).toArray(),
      db.collection<CustomerDocument>('customers').find({ is_active: 1, $or: [{ customer_code: rx }, { full_name: rx }, { primary_mobile: rx }] }).project({ customer_code: 1, full_name: 1, primary_mobile: 1, city: 1 }).limit(6).toArray(),
      db.collection<KarigarDocument>('karigars').find({ is_active: 1, $or: [{ karigar_code: rx }, { full_name: rx }, { mobile: rx }] }).project({ karigar_code: 1, full_name: 1, mobile: 1, work_category: 1 }).limit(6).toArray(),
      db.collection<MaterialDocument>('materials').find({ is_active: 1, $or: [{ material_code: rx }, { name: rx }] }).project({ material_code: 1, name: 1, category: 1, available_qty: 1, unit: 1 }).limit(5).toArray(),
      db.collection<EquipmentDocument>('equipment').find({ is_active: 1, $or: [{ equipment_code: rx }, { name: rx }, { serial_number: rx }] }).project({ equipment_code: 1, name: 1, available_qty: 1, total_qty: 1 }).limit(5).toArray(),
    ]);
    res.json({
      orders: orders.map(row => ({ id: row._id, order_code: row.order_code, title: row.title, order_type: row.order_type, status: row.status, customer_name_snapshot: row.customer_name_snapshot, due_date: row.due_date, agreed_total_paise: row.agreed_total_paise })),
      customers: customers.map(row => ({ id: row._id, customer_code: row.customer_code, full_name: row.full_name, primary_mobile: row.primary_mobile, city: row.city })),
      karigars: karigars.map(row => ({ id: row._id, karigar_code: row.karigar_code, full_name: row.full_name, mobile: row.mobile, work_category: row.work_category })),
      materials: materials.map(row => ({ id: row._id, material_code: row.material_code, name: row.name, category: row.category, available_qty: row.available_qty, unit: row.unit })),
      equipment: equipment.map(row => ({ id: row._id, equipment_code: row.equipment_code, name: row.name, available_qty: row.available_qty, total_qty: row.total_qty })),
    });
  } catch (err) { next(err); }
});
router.get('/demo-status', async (_req, res, next) => {
  try { res.json(await getMongoDemoStats()); } catch (err) { next(err); }
});
router.post('/seed-demo', async (req, res, next) => { try { res.json(await seedMongoDemoData(req.admin!.id)); } catch (err) { next(err); } });
router.post('/clear-demo', async (req, res, next) => { try { res.json(await clearMongoDemoData(req.admin!.id)); } catch (err) { next(err); } });
router.get('/backup/json', async (req, res, next) => {
  try { const dump = await exportMongoBackup(); await writeMongoActivity(defaultMongoDomainStore, { adminId: req.admin!.id, action: 'BACKUP_JSON_EXPORTED', entityType: 'SYSTEM', summary: `Exported MongoDB business backup (${Object.keys(dump.collections).length} collections)` }); res.setHeader('Content-Type', 'application/json'); res.setHeader('Content-Disposition', `attachment; filename="prisha-backup-${todayIST()}.json"`); res.send(JSON.stringify(dump, null, 2)); } catch (err) { next(err); }
});
router.post('/backup/restore', async (req, res, next) => {
  try {
    const dryRun = req.body?.dryRun !== false;
    const result = await restoreMongoBackup(req.body?.backup, { dryRun, confirmation: typeof req.body?.confirmation === 'string' ? req.body.confirmation : undefined });
    if (!dryRun && result.validation.valid) await writeMongoActivity(defaultMongoDomainStore, { adminId: req.admin!.id, action: 'BACKUP_JSON_RESTORED', entityType: 'SYSTEM', summary: 'Restored a validated MongoDB business backup' });
    res.json(result);
  } catch (err) { next(err); }
});
router.get('/backup/db', async (_req, res, next) => { try { res.json({ error: 'Raw database file download is unavailable for MongoDB. Use /api/system/backup/json for a MongoDB-native backup.' }); } catch (err) { next(err); } });
router.get('/files/:filename', (req, res) => { const fullPath = resolveUploadFilePath(req.params.filename); if (!fullPath || !fs.existsSync(fullPath)) return res.status(404).json({ error: 'File not found' }); res.sendFile(fullPath); });
export default router;
