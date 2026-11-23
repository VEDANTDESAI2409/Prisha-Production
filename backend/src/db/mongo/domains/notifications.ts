import { z } from 'zod';
import crypto from 'node:crypto';
import type { Document, Filter } from 'mongodb';
import type { FcmDeviceTokenDocument, NotificationDocument, NotificationOutboxDocument } from './models';
import { defaultMongoDomainStore, MongoDomainError, newMongoId, normalizeDomainWriteError, runDomainTransaction, toApiDocument, type MongoDomainStore } from './common';
import { getBusinessSettings, updateBusinessSettings } from './settings';

const notificationSchema = z.object({ type: z.string().trim().min(1).max(80), title: z.string().trim().min(1).max(180), message: z.string().trim().min(1).max(2000), severity: z.enum(['INFO', 'WARNING', 'DANGER', 'SUCCESS']).default('INFO'), entityType: z.string().max(60).nullable().optional(), entityId: z.string().max(120).nullable().optional(), dedupeKey: z.string().max(250).nullable().optional(), scheduledFor: z.string().datetime().nullable().optional(), push: z.boolean().default(false) });

export async function createMongoNotification(input: unknown, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = notificationSchema.parse(input);
  try {
    return await runDomainTransaction(store, async session => {
      if (body.dedupeKey) {
        const existing = await store.database().collection<NotificationDocument>('notifications').findOne({ dedupe_key: body.dedupeKey }, { session });
        if (existing) return { notification: toApiDocument(existing), deduplicated: true };
      }
      const now = new Date().toISOString();
      const tokens = body.push ? await store.database().collection<FcmDeviceTokenDocument>('fcm_device_tokens').find({}).toArray() : [];
      const requiresDelivery = body.push && tokens.length > 0;
      const notification: NotificationDocument = { _id: newMongoId(), type: body.type, title: body.title, message: body.message, severity: body.severity, entity_type: body.entityType ?? null, entity_id: body.entityId ?? null, dedupe_key: body.dedupeKey ?? null, is_read: 0, read_at: null, delivery_channel: requiresDelivery ? 'FCM' : 'IN_APP', delivery_status: requiresDelivery ? 'PENDING' : 'DELIVERED', retry_count: 0, delivery_error: null, scheduled_for: body.scheduledFor ?? null, delivered_at: requiresDelivery ? null : now, created_at: now };
      await store.database().collection<NotificationDocument>('notifications').insertOne(notification, { session });
      if (requiresDelivery) {
        const outbox = store.database().collection<NotificationOutboxDocument>('notification_outbox');
        await outbox.insertMany(tokens.map(token => ({ _id: newMongoId(), delivery_id: `${notification._id}:${token._id}`, notification_id: notification._id, device_token_id: token._id, status: 'PENDING' as const, attempts: 0, max_attempts: 6, next_attempt_at: body.scheduledFor ?? now, lease_owner: null, lease_until: null, provider_message_id: null, last_error: null, created_at: now, updated_at: now })), { session });
      }
      return { notification: toApiDocument(notification), deduplicated: false };
    });
  } catch (error) { normalizeDomainWriteError(error); }
}

export async function listMongoNotifications(options: { unreadOnly?: boolean; type?: string; limit?: number } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<NotificationDocument> = {};
  if (options.unreadOnly) filter.is_read = 0;
  if (options.type) filter.type = options.type;
  const limit = Math.max(1, Math.min(options.limit ?? 200, 500));
  const collection = store.database().collection<NotificationDocument>('notifications');
  const notifications = await collection.find(filter).sort({ created_at: -1 }).limit(limit).toArray();
  const unreadCount = await collection.countDocuments({ is_read: 0 });
  return { notifications: notifications.map(toApiDocument), unreadCount };
}

export async function markMongoNotificationRead(id: string, isRead = true, store: MongoDomainStore = defaultMongoDomainStore) {
  const result = await store.database().collection<NotificationDocument>('notifications').updateOne({ _id: id }, { $set: { is_read: isRead ? 1 : 0, read_at: isRead ? new Date().toISOString() : null } });
  if (result.matchedCount === 0) throw new MongoDomainError('Notification not found.', 404, 'not_found');
  return { ok: true };
}

export async function markAllMongoNotificationsRead(store: MongoDomainStore = defaultMongoDomainStore) {
  const result = await store.database().collection<NotificationDocument>('notifications').updateMany({ is_read: 0 }, { $set: { is_read: 1, read_at: new Date().toISOString() } });
  return { ok: true, modifiedCount: result.modifiedCount };
}

const deviceTokenSchema = z.object({ token: z.string().trim().min(10).max(4096), deviceLabel: z.string().trim().max(120).optional(), platform: z.string().trim().max(40).optional() });
export async function registerMongoDeviceToken(input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = deviceTokenSchema.parse(input);
  const collection = store.database().collection<FcmDeviceTokenDocument>('fcm_device_tokens');
  const now = new Date().toISOString();
  try {
    const result = await collection.findOneAndUpdate({ token: body.token }, { $set: { admin_id: adminId, device_label: body.deviceLabel ?? 'Web Browser', platform: body.platform ?? 'web', last_used_at: now }, $setOnInsert: { _id: newMongoId(), created_at: now } }, { upsert: true, returnDocument: 'after' });
    if (!result) throw new MongoDomainError('Device token registration failed.', 500);
    return { ok: true, device: { id: result._id, admin_id: result.admin_id, device_label: result.device_label, platform: result.platform, created_at: result.created_at, last_used_at: result.last_used_at } };
  } catch (error) { normalizeDomainWriteError(error); }
}

export async function removeMongoDeviceToken(token: string, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const cleanToken = z.string().trim().min(10).max(4096).parse(token);
  const result = await store.database().collection<FcmDeviceTokenDocument>('fcm_device_tokens').deleteOne({ token: cleanToken, admin_id: adminId });
  return { ok: true, removed: result.deletedCount };
}

export interface PushPayload { notificationId: string; type: string; title: string; message: string; entityType: string | null; entityId: string | null; deliveryId: string }
export interface NotificationProvider { send(token: string, payload: PushPayload): Promise<{ messageId: string }> }
export class NotificationDeliveryError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); this.name = 'NotificationDeliveryError'; }
}

export interface MongoFcmConfig { projectId: string; clientEmail: string; privateKey: string }
function isStringRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
export function createMongoFcmProvider(config: MongoFcmConfig, fetcher: typeof fetch = fetch): NotificationProvider {
  let cachedAccessToken = '';
  let tokenExpiresAt = 0;
  async function accessToken(): Promise<string> {
    if (cachedAccessToken && tokenExpiresAt > Date.now() + 30_000) return cachedAccessToken;
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({ iss: config.clientEmail, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256'); signer.update(`${header}.${claims}`);
    const assertion = `${header}.${claims}.${signer.sign(config.privateKey, 'base64url')}`;
    let response: Response;
    try { response = await fetcher('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) }); }
    catch { throw new NotificationDeliveryError('FCM authentication endpoint unavailable.', true); }
    let body: Record<string, unknown> = {};
    try { const parsed: unknown = await response.json(); if (isStringRecord(parsed)) body = parsed; } catch { /* retain generic provider error */ }
    if (!response.ok || typeof body.access_token !== 'string') throw new NotificationDeliveryError('FCM authentication was rejected.', response.status === 429 || response.status >= 500);
    cachedAccessToken = body.access_token;
    tokenExpiresAt = Date.now() + (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000;
    return cachedAccessToken;
  }
  return {
    async send(token, payload) {
      const bearer = await accessToken();
      let response: Response;
      try {
        response = await fetcher(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`, {
          method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: { token, notification: { title: payload.title, body: payload.message }, data: { entityType: payload.entityType ?? '', entityId: payload.entityId ?? '', type: payload.type, deliveryId: payload.deliveryId } } }),
        });
      } catch { throw new NotificationDeliveryError('FCM delivery endpoint unavailable.', true); }
      let body: Record<string, unknown> = {};
      try { const parsed: unknown = await response.json(); if (isStringRecord(parsed)) body = parsed; } catch { /* invalid provider response is a failure */ }
      if (!response.ok) throw new NotificationDeliveryError('FCM rejected the notification.', response.status === 429 || response.status >= 500);
      if (typeof body.name !== 'string' || !body.name) throw new NotificationDeliveryError('FCM returned no delivery identifier.', true);
      return { messageId: body.name };
    },
  };
}

export async function dispatchNextMongoNotification(provider: NotificationProvider, workerId: string, now = new Date(), store: MongoDomainStore = defaultMongoDomainStore): Promise<{ claimed: boolean; delivered?: boolean; retryable?: boolean }> {
  const nowIso = now.toISOString();
  const leaseUntil = new Date(now.getTime() + 60_000).toISOString();
  const jobs = store.database().collection<NotificationOutboxDocument>('notification_outbox');
  const candidate = await jobs.findOneAndUpdate({ next_attempt_at: { $lte: nowIso }, $or: [{ status: 'PENDING' }, { status: 'PROCESSING', lease_until: { $lte: nowIso } }] }, { $set: { status: 'PROCESSING', lease_owner: workerId, lease_until: leaseUntil, updated_at: nowIso } }, { sort: { next_attempt_at: 1, created_at: 1 }, returnDocument: 'after' });
  if (!candidate) return { claimed: false };
  const notification = await store.database().collection<NotificationDocument>('notifications').findOne({ _id: candidate.notification_id });
  const token = await store.database().collection<FcmDeviceTokenDocument>('fcm_device_tokens').findOne({ _id: candidate.device_token_id });
  if (!notification || !token) {
    await jobs.updateOne({ _id: candidate._id, status: 'PROCESSING', lease_owner: workerId }, { $set: { status: 'FAILED', last_error: 'Notification or device token is no longer available.', lease_owner: null, lease_until: null, updated_at: nowIso }, $inc: { attempts: 1 } });
    const pending = await jobs.countDocuments({ notification_id: candidate.notification_id, status: { $in: ['PENDING', 'PROCESSING'] } });
    const failed = await jobs.countDocuments({ notification_id: candidate.notification_id, status: 'FAILED' });
    if (pending === 0 && failed > 0) await store.database().collection<NotificationDocument>('notifications').updateOne({ _id: candidate.notification_id }, { $set: { delivery_status: 'FAILED', delivery_error: 'Notification or device token is no longer available.' }, $inc: { retry_count: 1 } });
    return { claimed: true, delivered: false, retryable: false };
  }
  try {
    const outcome = await provider.send(token.token, { notificationId: notification._id, type: notification.type, title: notification.title, message: notification.message, entityType: notification.entity_type, entityId: notification.entity_id, deliveryId: candidate.delivery_id });
    const completedAt = new Date().toISOString();
    const update = await jobs.updateOne({ _id: candidate._id, status: 'PROCESSING', lease_owner: workerId }, { $set: { status: 'DELIVERED', provider_message_id: outcome.messageId, last_error: null, lease_owner: null, lease_until: null, updated_at: completedAt }, $inc: { attempts: 1 } });
    if (update.modifiedCount !== 1) throw new NotificationDeliveryError('Delivery lease was lost before acknowledgment.', true);
    const remaining = await jobs.countDocuments({ notification_id: notification._id, status: { $nin: ['DELIVERED', 'CANCELLED'] } });
    if (remaining === 0) await store.database().collection<NotificationDocument>('notifications').updateOne({ _id: notification._id }, { $set: { delivery_status: 'DELIVERED', delivered_at: completedAt, delivery_error: null } });
    return { claimed: true, delivered: true };
  } catch (error) {
    const retryable = error instanceof NotificationDeliveryError ? error.retryable : true;
    const attempts = candidate.attempts + 1;
    const shouldRetry = retryable && attempts < candidate.max_attempts;
    const retryAt = new Date(now.getTime() + Math.min(60 * 60_000, 2 ** attempts * 1000)).toISOString();
    const message = error instanceof NotificationDeliveryError ? error.retryable ? 'Retryable FCM delivery failure.' : 'Permanent FCM delivery failure.' : 'FCM provider request failed.';
    await jobs.updateOne({ _id: candidate._id, status: 'PROCESSING', lease_owner: workerId }, { $set: { status: shouldRetry ? 'PENDING' : 'FAILED', next_attempt_at: shouldRetry ? retryAt : candidate.next_attempt_at, last_error: message, lease_owner: null, lease_until: null, updated_at: new Date().toISOString() }, $inc: { attempts: 1 } });
    const pending = await jobs.countDocuments({ notification_id: notification._id, status: { $in: ['PENDING', 'PROCESSING'] } });
    const failed = await jobs.countDocuments({ notification_id: notification._id, status: 'FAILED' });
    if (pending === 0 && failed > 0) await store.database().collection<NotificationDocument>('notifications').updateOne({ _id: notification._id }, { $set: { delivery_status: 'FAILED', delivery_error: message }, $inc: { retry_count: 1 } });
    return { claimed: true, delivered: false, retryable: shouldRetry };
  }
}

export async function listMongoNotificationDeliveryLogs(options: { limit?: number } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const rows = await store.database().collection<NotificationOutboxDocument>('notification_outbox').find({}).sort({ created_at: -1 }).limit(Math.max(1, Math.min(options.limit ?? 200, 500))).toArray();
  return { logs: rows.map(row => ({ id: row._id, deliveryId: row.delivery_id, notificationId: row.notification_id, status: row.status, attempts: row.attempts, maxAttempts: row.max_attempts, nextAttemptAt: row.next_attempt_at, providerMessageId: row.provider_message_id, detail: row.last_error, createdAt: row.created_at, updatedAt: row.updated_at })) };
}

export async function retryMongoNotificationDelivery(id: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const now = new Date().toISOString();
  const job = await store.database().collection<NotificationOutboxDocument>('notification_outbox').findOneAndUpdate({ _id: id, status: 'FAILED', $expr: { $lt: ['$attempts', '$max_attempts'] } }, { $set: { status: 'PENDING', next_attempt_at: now, last_error: null, updated_at: now } }, { returnDocument: 'after' });
  if (!job) throw new MongoDomainError('Delivery is not retryable or has exhausted its attempts.', 409, 'conflict');
  await store.database().collection<NotificationDocument>('notifications').updateOne({ _id: job.notification_id }, { $set: { delivery_status: 'PENDING', delivery_error: null } });
  return { ok: true };
}

const prefsSchema = z.object({ reminderTwoDaysBefore: z.boolean().optional(), reminderOnDeadlineDay: z.boolean().optional(), overdueOrderAlerts: z.boolean().optional(), lowStockAlerts: z.boolean().optional(), pendingSalaryAlerts: z.boolean().optional(), pendingCustomerPaymentAlerts: z.boolean().optional(), upcomingEventAlerts: z.boolean().optional(), pushEnabled: z.boolean().optional() }).strict();
export async function getMongoNotificationPreferences(store: MongoDomainStore = defaultMongoDomainStore) {
  return (await getBusinessSettings(store)).notificationPrefs;
}
export async function updateMongoNotificationPreferences(input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const changes = prefsSchema.parse(input);
  const settings = await getBusinessSettings(store);
  const notificationPrefs = { ...settings.notificationPrefs, ...changes };
  await updateBusinessSettings({ businessName: settings.businessName, tagline: settings.tagline, logoDataUrl: settings.logoDataUrl, timezone: settings.timezone, currencyCode: settings.currencyCode, defaultDailyWagePaise: settings.defaultDailyWagePaise, halfDayMultiplierBps: settings.halfDayMultiplierBps, orderCategories: settings.orderCategories, productCategories: settings.productCategories, serviceCategories: settings.serviceCategories, materialCategories: settings.materialCategories, expenseCategories: settings.expenseCategories, paymentMethods: settings.paymentMethods, units: settings.units, notificationPrefs }, adminId, store);
  return { notificationPrefs };
}
