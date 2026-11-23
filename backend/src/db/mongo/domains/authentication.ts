import type { ClientSession, Document, Filter } from 'mongodb';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { defaultMongoDomainStore, MongoDomainError, newMongoId, normalizeDomainWriteError, runDomainTransaction, writeMongoActivity, type MongoDomainStore } from './common';
import { initializeMongoDomainDefaults } from './settings';
import type { AdminDocument, AdminSessionDocument } from './models';

export interface AdminPublicProfile {
  id: string;
  name: string;
  username: string;
  email: string;
  role: AdminDocument['role'];
}

function publicAdmin(admin: AdminDocument): AdminPublicProfile {
  return { id: admin._id, name: admin.name, username: admin.username, email: admin.email, role: admin.role };
}

async function findAdminByIdentifier(identifier: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const normalized = identifier.trim().toLowerCase();
  const admin = await store.database().collection<AdminDocument>('admins').findOne({
    $or: [{ username: normalized }, { email: normalized }],
  });
  return admin;
}

export async function verifyAdminCredentials(identifier: string, password: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<AdminPublicProfile | null> {
  const admin = await findAdminByIdentifier(identifier, store);
  if (!admin || admin.is_active !== 1 || !await bcrypt.compare(password, admin.password_hash)) return null;
  return publicAdmin(admin);
}

export async function verifyAdminRecoveryKey(identifier: string, recoveryKey: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<{ adminId: string } | null> {
  const admin = await findAdminByIdentifier(identifier, store);
  if (!admin || admin.is_active !== 1 || !await bcrypt.compare(recoveryKey.trim(), admin.recovery_key_hash)) return null;
  return { adminId: admin._id };
}

export async function findAdminRecoveryIdentity(identifier: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const admin = await findAdminByIdentifier(identifier, store);
  return admin && admin.is_active === 1 ? { id: admin._id, name: admin.name, email: admin.email } : null;
}

export async function verifyCurrentAdminPassword(adminId: string, password: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<boolean> {
  const admin = await store.database().collection<AdminDocument>('admins').findOne({ _id: adminId, is_active: 1 });
  return admin ? bcrypt.compare(password, admin.password_hash) : false;
}

export async function recordAdminLogin(adminId: string, now: string, deviceLabel: string, ipAddress?: string | null, store: MongoDomainStore = defaultMongoDomainStore): Promise<void> {
  const result = await store.database().collection<AdminDocument>('admins').updateOne(
    { _id: adminId, is_active: 1 }, { $set: { last_login_at: now, updated_at: now } }
  );
  if (result.matchedCount === 0) throw new MongoDomainError('Admin account not found or inactive.', 404, 'not_found');
  await writeMongoActivity(store, { adminId, action: 'ADMIN_LOGIN', entityType: 'ADMIN', entityId: adminId, summary: `Signed in from ${deviceLabel}`, ipAddress });
}

export async function getAdminPublicProfile(adminId: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<AdminPublicProfile | null> {
  const admin = await store.database().collection<AdminDocument>('admins').findOne({ _id: adminId, is_active: 1 });
  return admin ? publicAdmin(admin) : null;
}

export async function isAdminSetupRequired(store: MongoDomainStore = defaultMongoDomainStore): Promise<boolean> {
  return (await store.database().collection<AdminDocument>('admins').countDocuments({})) === 0;
}

export interface InitialAdminInput {
  id?: string;
  name: string;
  username: string;
  email: string;
  passwordHash: string;
  recoveryKeyHash: string;
  businessName?: string;
  now: string;
  ipAddress?: string | null;
}

const initialAdminSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(2).max(100),
  username: z.string().trim().min(3).max(50).regex(/^[a-zA-Z0-9._-]+$/),
  email: z.string().trim().email(),
  passwordHash: z.string().min(1),
  recoveryKeyHash: z.string().min(1),
  businessName: z.string().trim().min(2).max(120).optional(),
  now: z.string().min(1),
  ipAddress: z.string().nullable().optional(),
});

export async function createInitialAdmin(
  input: InitialAdminInput,
  store: MongoDomainStore = defaultMongoDomainStore
): Promise<AdminPublicProfile> {
  const body = initialAdminSchema.parse(input);
  const username = body.username.toLowerCase();
  const email = body.email.toLowerCase();
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const counters = store.database().collection<AdminSetupLockDocument>('code_counters');
      await counters.findOneAndUpdate(
        { _id: 'admin_setup_lock' },
        { $inc: { next_seq: 1 } },
        { upsert: true, returnDocument: 'after', session }
      );
      const admins = store.database().collection<AdminDocument>('admins');
      if (await admins.countDocuments({}, { session }) !== 0) {
        throw new MongoDomainError('Initial admin setup is already complete. Public registration is disabled.', 403, 'conflict');
      }
      const admin: AdminDocument = {
        _id: body.id ?? newMongoId(),
        name: body.name,
        username,
        email,
        password_hash: body.passwordHash,
        recovery_key_hash: body.recoveryKeyHash,
        reset_token_hash: null,
        reset_token_expires_at: null,
        role: 'OWNER_ADMIN',
        is_active: 1,
        last_login_at: body.now,
        created_at: body.now,
        updated_at: body.now,
      };
      await admins.insertOne(admin, { session });
      await initializeMongoDomainDefaults(store, session, body.businessName);
      await writeMongoActivity(store, {
        adminId: admin._id,
        action: 'ADMIN_INITIAL_SETUP',
        entityType: 'ADMIN',
        entityId: admin._id,
        summary: `Owner admin account initialized (${username})`,
        ipAddress: body.ipAddress,
      }, session);
      return publicAdmin(admin);
    });
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

interface AdminSetupLockDocument extends Document {
  _id: string;
  next_seq: number;
}

export interface CreateAdminSessionInput {
  id?: string;
  adminId: string;
  tokenHash: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  deviceLabel?: string | null;
  expiresAt: string;
  now: string;
}

export async function createAdminSession(input: CreateAdminSessionInput, store: MongoDomainStore = defaultMongoDomainStore) {
  const admins = store.database().collection<AdminDocument>('admins');
  const admin = await admins.findOne({ _id: input.adminId, is_active: 1 });
  if (!admin) throw new MongoDomainError('Admin account not found or inactive.', 404, 'not_found');
  const session: AdminSessionDocument = {
    _id: input.id ?? newMongoId(), admin_id: input.adminId, token_hash: input.tokenHash,
    user_agent: input.userAgent ?? null, ip_address: input.ipAddress ?? null, device_label: input.deviceLabel ?? null,
    expires_at: input.expiresAt, revoked_at: null, created_at: input.now, last_seen_at: input.now,
  };
  try {
    await store.database().collection<AdminSessionDocument>('admin_sessions').insertOne(session);
    return { id: session._id, expiresAt: session.expires_at };
  } catch (error) {
    normalizeDomainWriteError(error);
  }
}

export async function validateAdminSession(tokenHash: string, now: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const sessions = store.database().collection<AdminSessionDocument>('admin_sessions');
  const session = await sessions.findOne({ token_hash: tokenHash });
  if (!session || session.revoked_at) return null;
  if (session.expires_at <= now) {
    await sessions.updateOne({ _id: session._id, revoked_at: null }, { $set: { revoked_at: now } });
    return null;
  }
  const admin = await store.database().collection<AdminDocument>('admins').findOne({ _id: session.admin_id, is_active: 1 });
  if (!admin || admin.role !== 'OWNER_ADMIN') return null;
  void sessions.updateOne({ _id: session._id, revoked_at: null }, { $set: { last_seen_at: now } }).catch(() => undefined);
  return { admin: publicAdmin(admin), session: { id: session._id, expiresAt: session.expires_at } };
}

export async function listAdminSessions(adminId: string, now: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const sessions = await store.database().collection<AdminSessionDocument>('admin_sessions')
    .find({ admin_id: adminId, revoked_at: null, expires_at: { $gt: now } })
    .sort({ last_seen_at: -1 }).toArray();
  return sessions.map(session => ({
    id: session._id,
    device_label: session.device_label,
    ip_address: session.ip_address,
    expires_at: session.expires_at,
    revoked_at: session.revoked_at,
    created_at: session.created_at,
    last_seen_at: session.last_seen_at,
  }));
}

export async function revokeAdminSessionByTokenHash(tokenHash: string, now: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<void> {
  await store.database().collection<AdminSessionDocument>('admin_sessions').updateOne(
    { token_hash: tokenHash, revoked_at: null }, { $set: { revoked_at: now } }
  );
}

export async function revokeAdminSession(adminId: string, sessionId: string, now: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<void> {
  await store.database().collection<AdminSessionDocument>('admin_sessions').updateOne(
    { _id: sessionId, admin_id: adminId, revoked_at: null }, { $set: { revoked_at: now } }
  );
}

export async function changeAdminPassword(
  adminId: string,
  passwordHash: string,
  currentSessionId: string,
  revokeOtherSessions: boolean,
  now: string,
  store: MongoDomainStore = defaultMongoDomainStore
): Promise<void> {
  await runDomainTransaction(store, async (session: ClientSession) => {
    const admins = store.database().collection<AdminDocument>('admins');
    const result = await admins.updateOne({ _id: adminId, is_active: 1 }, { $set: { password_hash: passwordHash, updated_at: now } }, { session });
    if (result.matchedCount === 0) throw new MongoDomainError('Admin account not found.', 404, 'not_found');
    if (revokeOtherSessions) {
      await store.database().collection<AdminSessionDocument>('admin_sessions').updateMany(
        { admin_id: adminId, _id: { $ne: currentSessionId }, revoked_at: null }, { $set: { revoked_at: now } }, { session }
      );
    }
    await writeMongoActivity(store, { adminId, action: 'ADMIN_PASSWORD_CHANGED', entityType: 'ADMIN', entityId: adminId, summary: 'Administrator password updated' }, session);
    return true;
  });
}

export async function setRecoveryKeyHash(adminId: string, recoveryKeyHash: string, now: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<void> {
  const result = await store.database().collection<AdminDocument>('admins').updateOne(
    { _id: adminId, is_active: 1 }, { $set: { recovery_key_hash: recoveryKeyHash, updated_at: now } }
  );
  if (result.matchedCount === 0) throw new MongoDomainError('Admin account not found.', 404, 'not_found');
  await writeMongoActivity(store, { adminId, action: 'RECOVERY_KEY_ROTATED', entityType: 'ADMIN', entityId: adminId, summary: 'Master recovery key regenerated' });
}

export async function issueAdminResetToken(adminId: string, resetTokenHash: string, expiresAt: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<void> {
  const result = await store.database().collection<AdminDocument>('admins').updateOne(
    { _id: adminId, is_active: 1 }, { $set: { reset_token_hash: resetTokenHash, reset_token_expires_at: expiresAt } }
  );
  if (result.matchedCount === 0) throw new MongoDomainError('Admin account not found.', 404, 'not_found');
}

export async function findAdminByValidResetHash(resetTokenHash: string, now: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<AdminDocument> = { reset_token_hash: resetTokenHash, reset_token_expires_at: { $gt: now }, is_active: 1 };
  const admin = await store.database().collection<AdminDocument>('admins').findOne(filter);
  return admin ? { id: admin._id } : null;
}

export async function verifyRecoveryKeyForPasswordReset(identifier: string, recoveryKey: string, store: MongoDomainStore = defaultMongoDomainStore): Promise<{ id: string } | null> {
  const verified = await verifyAdminRecoveryKey(identifier, recoveryKey, store);
  return verified ? { id: verified.adminId } : null;
}

export async function resetAdminPassword(
  adminId: string,
  passwordHash: string,
  now: string,
  store: MongoDomainStore = defaultMongoDomainStore
): Promise<void> {
  await runDomainTransaction(store, async (session: ClientSession) => {
    const result = await store.database().collection<AdminDocument>('admins').updateOne(
      { _id: adminId, is_active: 1 },
      { $set: { password_hash: passwordHash, reset_token_hash: null, reset_token_expires_at: null, updated_at: now } },
      { session }
    );
    if (result.matchedCount === 0) throw new MongoDomainError('Admin account not found.', 404, 'not_found');
    await store.database().collection<AdminSessionDocument>('admin_sessions').updateMany(
      { admin_id: adminId, revoked_at: null }, { $set: { revoked_at: now } }, { session }
    );
    await writeMongoActivity(store, { adminId, action: 'ADMIN_PASSWORD_RESET', entityType: 'ADMIN', entityId: adminId, summary: 'Admin password reset and prior sessions revoked' }, session);
    return true;
  });
}
