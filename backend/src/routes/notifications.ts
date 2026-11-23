import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { defaultMongoDomainStore } from '../db/mongo/domains/common';
import { generateMongoOperationalReminders } from '../db/mongo/domains/reminders';
import { listMongoNotifications, markMongoNotificationRead, markAllMongoNotificationsRead, registerMongoDeviceToken, removeMongoDeviceToken, listMongoNotificationDeliveryLogs } from '../db/mongo/domains/notifications';
import { requireAdmin } from '../middleware/auth';

const router = Router();
router.use(requireAdmin);
router.get('/', async (req, res, next) => { try { const result = await listMongoNotifications({ unreadOnly: req.query.unreadOnly === 'true', type: req.query.type ? String(req.query.type) : undefined }); const registeredDevices = await defaultMongoDomainStore.database().collection('fcm_device_tokens').countDocuments(); res.json({ ...result, pushStatus: { fcmConfigured: env.fcm.isConfigured, registeredDevices, timezone: 'Asia/Kolkata' } }); } catch (err) { next(err); } });
router.post('/run-sweep', async (_req, res, next) => { try { res.json(await generateMongoOperationalReminders()); } catch (err) { next(err); } });
router.get('/logs', async (_req, res, next) => { try { res.json(await listMongoNotificationDeliveryLogs({ limit: 200 })); } catch (err) { next(err); } });
router.patch('/:id/read', async (req, res, next) => { try { const { isRead } = z.object({ isRead: z.boolean().default(true) }).parse(req.body || {}); res.json(await markMongoNotificationRead(req.params.id, isRead)); } catch (err) { next(err); } });
router.post('/read-all', async (_req, res, next) => { try { res.json(await markAllMongoNotificationsRead()); } catch (err) { next(err); } });
router.post('/fcm-token', async (req, res, next) => { try { const device = await registerMongoDeviceToken(z.object({ token: z.string().min(10), deviceLabel: z.string().max(120).optional(), platform: z.string().max(40).optional() }).parse(req.body), req.admin!.id); res.json({ ...device, fcmConfigured: env.fcm.isConfigured, message: env.fcm.isConfigured ? 'Push notification token registered.' : 'Device token saved, but server FCM credentials are not configured yet.' }); } catch (err) { next(err); } });
router.delete('/fcm-token', async (req, res, next) => { try { const rawToken = typeof req.body?.token === 'string' ? req.body.token : typeof req.query?.token === 'string' ? req.query.token : ''; const { token } = z.object({ token: z.string().min(10) }).parse({ token: rawToken }); res.json(await removeMongoDeviceToken(token, req.admin!.id)); } catch (err) { next(err); } });
export default router;
