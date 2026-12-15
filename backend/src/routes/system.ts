import fs from 'node:fs';
import { Router } from 'express';
import { env } from '../config/env';
import { mongoConnection } from '../db/mongo/connection';
import { findGridFSFile, listGridFSFiles, openGridFSDownloadStream, PRISHA_GRIDFS_BUCKET_NAME } from '../db/mongo/gridfs';
import { defaultMongoDomainStore, writeMongoActivity } from '../db/mongo/domains/common';
import { exportMongoBackup, MAX_BACKUP_RECOMMENDED_RAW_BYTES, MAX_BACKUP_UPLOAD_BYTES, MONGO_BACKUP_COLLECTIONS, MONGO_BACKUP_EXCLUDED_SECURITY_COLLECTIONS, MONGO_BACKUP_VERSION, restoreMongoBackup } from '../db/mongo/domains/backup';
import { clearMongoDemoData, getMongoDemoStats, seedMongoDemoData } from '../db/mongo/domains/demo';
import { cleanupMongoOrphanGridFSFiles, DEFAULT_ORPHAN_MIN_AGE_MS, detectMimeFromBuffer, inspectMongoOrphanGridFSFiles, ORPHAN_CLEANUP_CONFIRMATION } from '../db/mongo/domains/files';
import { getMongoSystemHealth } from '../db/mongo/domains/system';
import type { CustomerDocument, EquipmentDocument, ExpenseDocument, KarigarDocument, MaterialDocument, OrderAttachmentDocument, OrderDocument } from '../db/mongo/domains/models';
import { requireAdmin } from '../middleware/auth';
import { uploadBackupMemory } from '../middleware/upload';
import { buildSecureDownloadHeaders, resolveUploadFilePath } from '../services/fileService';
import { todayIST } from '../utils/dates';

const router = Router();
router.get('/health', async (_req, res) => {
  try {
    const db = await getMongoSystemHealth();
    const ok = db.status === 'healthy';
    res.status(ok ? 200 : 503).json({
      status: ok ? 'healthy' : 'degraded',
      service: 'Prisha Production API',
      timezone: env.tz,
      timestamp: new Date().toISOString(),
      database: db.database,
      gridfs: db.gridfs,
      integrations: {
        smtpEmailRecovery: env.smtp.isConfigured ? 'configured' : 'not_configured',
        firebaseCloudMessaging: env.fcm.isConfigured ? 'configured' : 'not_configured',
      },
    });
  } catch {
    res.status(503).json({
      status: 'degraded',
      service: 'Prisha Production API',
      timezone: env.tz,
      timestamp: new Date().toISOString(),
      database: { ok: false },
      gridfs: { ok: false, bucketName: PRISHA_GRIDFS_BUCKET_NAME },
      integrations: {
        smtpEmailRecovery: env.smtp.isConfigured ? 'configured' : 'not_configured',
        firebaseCloudMessaging: env.fcm.isConfigured ? 'configured' : 'not_configured',
      },
    });
  }
});

router.use(requireAdmin);

router.get('/search', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ orders: [], customers: [], karigars: [], materials: [], equipment: [] });
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const db = defaultMongoDomainStore.database();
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

router.get('/backup/status', async (_req, res, next) => {
  try {
    const db = defaultMongoDomainStore.database();
    const [gridFiles, counts] = await Promise.all([
      listGridFSFiles(db),
      Promise.all(MONGO_BACKUP_COLLECTIONS.map(async name => [name, await db.collection(name).estimatedDocumentCount()] as const)),
    ]);
    const totalBytes = gridFiles.reduce((sum, f) => sum + f.length, 0);
    res.json({
      backupVersion: MONGO_BACKUP_VERSION,
      databaseName: mongoConnection.getDatabaseName(),
      timezone: 'Asia/Kolkata',
      collectionsCount: MONGO_BACKUP_COLLECTIONS.length,
      excludedSecurityCollections: MONGO_BACKUP_EXCLUDED_SECURITY_COLLECTIONS,
      tableCounts: Object.fromEntries(counts),
      gridfs: {
        bucketName: PRISHA_GRIDFS_BUCKET_NAME,
        totalFiles: gridFiles.length,
        totalBytes,
      },
      limits: {
        maxBackupUploadBytes: MAX_BACKUP_UPLOAD_BYTES,
        recommendedRawFilesMaxBytes: MAX_BACKUP_RECOMMENDED_RAW_BYTES,
        exceedsRestoreUploadLimit: totalBytes > MAX_BACKUP_RECOMMENDED_RAW_BYTES,
      },
    });
  } catch (err) { next(err); }
});

router.get('/backup/json', async (req, res, next) => {
  try {
    const dump = await exportMongoBackup();
    const serialized = JSON.stringify(dump);
    const byteLength = Buffer.byteLength(serialized, 'utf8');
    await writeMongoActivity(defaultMongoDomainStore, {
      adminId: req.admin!.id,
      action: 'BACKUP_JSON_EXPORTED',
      entityType: 'SYSTEM',
      summary: `Exported MongoDB v${dump.backupVersion} backup (${dump.collections.length} collections, ${dump.fileManifest.totalFiles} GridFS files, ${Math.round(byteLength / 1024)} KB)`,
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="prisha-backup-${todayIST()}.json"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    if (byteLength > MAX_BACKUP_UPLOAD_BYTES) {
      res.setHeader('X-Prisha-Backup-Warning', 'exceeds-restore-limit');
    }
    res.send(serialized);
  } catch (err) { next(err); }
});

router.post('/backup/restore', uploadBackupMemory.single('backupFile'), async (req, res, next) => {
  try {
    let backupPayload: unknown = req.body?.backup;
    if (req.file) {
      try {
        backupPayload = JSON.parse(req.file.buffer.toString('utf8'));
      } catch {
        return res.status(400).json({ error: 'Uploaded backup file is not valid JSON.' });
      }
    } else if (typeof backupPayload === 'string') {
      try {
        backupPayload = JSON.parse(backupPayload);
      } catch {
        return res.status(400).json({ error: 'Backup JSON payload is invalid.' });
      }
    }

    const rawDryRun = req.body?.dryRun;
    const dryRun = rawDryRun === false || rawDryRun === 'false' ? false : true;
    const confirmation = typeof req.body?.confirmation === 'string' ? req.body.confirmation : undefined;

    const result = await restoreMongoBackup(backupPayload, { dryRun, confirmation });
    if (!dryRun && result.validation.valid) {
      await writeMongoActivity(defaultMongoDomainStore, {
        adminId: req.admin!.id,
        action: 'BACKUP_JSON_RESTORED',
        entityType: 'SYSTEM',
        summary: `Restored MongoDB backup (${result.restoredCollections} collections, ${result.restoredFiles} GridFS files)`,
      });
    }
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/backup/db', (_req, res) => {
  res.status(410).json({
    error: 'Raw SQLite database file download is unavailable for MongoDB. Use /api/system/backup/json for a complete MongoDB + GridFS backup.',
  });
});

router.get('/files/orphans', async (req, res, next) => {
  try {
    const rawMins = req.query.minAgeMinutes;
    const minAgeMs = rawMins !== undefined && !Number.isNaN(Number(rawMins))
      ? Math.max(0, Number(rawMins) * 60_000)
      : DEFAULT_ORPHAN_MIN_AGE_MS;
    const report = await inspectMongoOrphanGridFSFiles(defaultMongoDomainStore, { minAgeMs });
    res.json({
      bucketName: report.bucketName,
      totalGridFiles: report.totalGridFiles,
      protectedReferencedCount: report.protectedReferencedCount,
      protectedRecentCount: report.protectedRecent.length,
      orphanCount: report.orphans.length,
      orphans: report.orphans.map(o => ({ fileId: o.fileId, filename: o.filename, length: o.length, uploadDate: o.uploadDate })),
      protectedRecent: report.protectedRecent.map(o => ({ fileId: o.fileId, filename: o.filename, length: o.length, uploadDate: o.uploadDate })),
    });
  } catch (err) { next(err); }
});

router.post('/files/cleanup-orphans', async (req, res, next) => {
  try {
    const rawDryRun = req.body?.dryRun;
    const dryRun = rawDryRun === false || rawDryRun === 'false' ? false : true;
    const confirmation = typeof req.body?.confirmation === 'string' ? req.body.confirmation : undefined;
    const rawMins = req.body?.minAgeMinutes;
    const minAgeMs = rawMins !== undefined && !Number.isNaN(Number(rawMins))
      ? Math.max(0, Number(rawMins) * 60_000)
      : DEFAULT_ORPHAN_MIN_AGE_MS;

    const result = await cleanupMongoOrphanGridFSFiles(defaultMongoDomainStore, {
      dryRun,
      confirmation,
      minAgeMs,
    });
    if (!result.dryRun && result.deletedCount > 0) {
      await writeMongoActivity(defaultMongoDomainStore, {
        adminId: req.admin!.id,
        action: 'ORPHAN_FILES_CLEANED',
        entityType: 'SYSTEM',
        summary: `Removed ${result.deletedCount} unreferenced GridFS file(s) from ${result.bucketName} (${result.protectedRecentCount} recent file(s) retained)`,
        metadata: { deletedFilenames: result.deletedFilenames },
      });
    }
    res.json({
      ...result,
      confirmationRequired: ORPHAN_CLEANUP_CONFIRMATION,
    });
  } catch (err) { next(err); }
});

router.get('/files/:filename', async (req, res, next) => {
  try {
    const requested = String(req.params.filename || '').trim();
    if (!requested || requested.includes('\0') || requested.includes('/') || requested.includes('\\') || requested === '.' || requested === '..') {
      return res.status(400).json({ error: 'Invalid file identifier' });
    }

    const db = defaultMongoDomainStore.database();
    const forceDownload = req.query.download === '1' || req.query.download === 'true';

    // Look up metadata in GridFS by safe storage filename (or 24-hex ObjectId if referenced directly)
    const isHexId = /^[a-f0-9]{24}$/i.test(requested);
    const gridFile = await findGridFSFile(db, isHexId ? { fileId: requested, filename: requested } : { filename: requested });

    if (gridFile) {
      const originalName =
        typeof gridFile.metadata.originalName === 'string' && gridFile.metadata.originalName
          ? gridFile.metadata.originalName
          : gridFile.filename;
      const headers = buildSecureDownloadHeaders({
        mimeType: gridFile.contentType,
        originalName,
        storageName: gridFile.filename,
        forceDownload,
      });
      res.set(headers);
      res.setHeader('Content-Length', String(gridFile.length));

      const stream = await openGridFSDownloadStream(db, gridFile);
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(404).json({ error: 'File stream unavailable' });
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
      return;
    }

    // Backward-compatible read-only fallback for legacy local disk uploads
    const fullPath = resolveUploadFilePath(requested);
    if (!fullPath || !fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'File not found' });
    }
    const stat = fs.lstatSync(fullPath);
    if (!stat.isFile()) {
      return res.status(404).json({ error: 'File not found' });
    }

    const [att, exp] = await Promise.all([
      db.collection<OrderAttachmentDocument>('order_attachments').findOne({ storage_path: requested }),
      db.collection<ExpenseDocument>('expenses').findOne({ receipt_path: requested }),
    ]);
    const sampleSize = requested.toLowerCase().endsWith('.csv') ? Math.min(stat.size, 10 * 1024 * 1024) : Math.min(stat.size, 4096);
    const headBuffer = Buffer.alloc(sampleSize);
    const fd = fs.openSync(fullPath, 'r');
    try {
      fs.readSync(fd, headBuffer, 0, headBuffer.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    const detectedMime = detectMimeFromBuffer(headBuffer, requested) || att?.mime_type || 'application/octet-stream';
    const headers = buildSecureDownloadHeaders({
      mimeType: detectedMime,
      originalName: att?.file_name || (exp ? `receipt-${exp.expense_code}` : requested),
      storageName: requested,
      forceDownload,
    });
    res.set(headers);
    res.setHeader('Content-Length', String(stat.size));

    const fileStream = fs.createReadStream(fullPath);
    fileStream.on('error', () => {
      if (!res.headersSent) {
        res.status(404).json({ error: 'File not found' });
      } else {
        res.destroy();
      }
    });
    fileStream.pipe(res);
  } catch (err) { next(err); }
});

export default router;
