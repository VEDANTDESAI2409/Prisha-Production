import { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { env } from '../config/env';
import {
  changeAdminPassword, createAdminSession, createInitialAdmin, findAdminByValidResetHash,
  findAdminRecoveryIdentity, isAdminSetupRequired, issueAdminResetToken, listAdminSessions,
  recordAdminLogin, resetAdminPassword, revokeAdminSession, revokeAdminSessionByTokenHash,
  setRecoveryKeyHash, validateAdminSession, verifyAdminCredentials, verifyAdminRecoveryKey,
  verifyCurrentAdminPassword,
} from '../db/mongo/domains/authentication';
import { getBusinessSettings } from '../db/mongo/domains/settings';
import { seedMongoDemoData } from '../db/mongo/domains/demo';
import {
  clearSessionCookie,
  deriveDeviceLabel,
  extractTokenFromRequest,
  generateOpaqueToken,
  hashSessionToken,
  requireAdmin,
  setSessionCookie,
} from '../middleware/auth';
import { authRateLimiter } from '../middleware/rateLimit';
import { nowISO } from '../utils/dates';

const router = Router();

const setupSchema = z.object({
  businessName: z.string().trim().min(2).max(120).optional(),
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(50)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may contain letters, numbers, dots, underscores, or hyphens'),
  email: z.string().trim().email('Valid email required'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  loadDemoData: z.boolean().optional(),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Email or username is required'),
  password: z.string().min(1, 'Password is required'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
  revokeOtherSessions: z.boolean().optional(),
});

const forgotPasswordSchema = z.object({
  identifier: z.string().trim().min(1),
  method: z.enum(['email', 'recovery_key']).default('recovery_key'),
  recoveryKey: z.string().trim().optional(),
});

const resetPasswordSchema = z.object({
  identifier: z.string().trim().min(1).optional(),
  resetToken: z.string().trim().optional(),
  recoveryKey: z.string().trim().optional(),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
});

function formatRecoveryKey(): string {
  const part = () => crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PRISHA-${part()}-${part()}-${part()}`;
}

async function createSessionAndSetCookie(req: import('express').Request, res: import('express').Response, adminId: string) {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashSessionToken(rawToken);
  const expiresAtDate = new Date(Date.now() + env.sessionTtlHours * 3600 * 1000);
  const userAgent = req.get('user-agent') || '';
  const ip = req.ip || req.socket?.remoteAddress || '';
  const now = nowISO();

  const session = await createAdminSession({ adminId, tokenHash, userAgent, ipAddress: ip, deviceLabel: deriveDeviceLabel(userAgent), expiresAt: expiresAtDate.toISOString(), now });

  setSessionCookie(req, res, rawToken, expiresAtDate);
  return { rawToken, sessionId: session.id, expiresAt: expiresAtDate.toISOString() };
}

router.get('/status', async (req, res, next) => {
  try {
    const setupRequired = await isAdminSetupRequired();
    const settings = await getBusinessSettings();

    let currentAdmin: NonNullable<Awaited<ReturnType<typeof validateAdminSession>>>['admin'] | null = null;
    if (!setupRequired) {
      const rawToken = extractTokenFromRequest(req);
      if (rawToken) {
        const session = await validateAdminSession(hashSessionToken(rawToken), nowISO());
        if (session) currentAdmin = session.admin;
      }
    }

    res.json({
      setupRequired,
      authenticated: Boolean(currentAdmin),
      admin: currentAdmin,
      businessName: settings.businessName,
      tagline: settings.tagline,
      logoDataUrl: settings.logoDataUrl,
      smtpConfigured: env.smtp.isConfigured,
      fcmConfigured: env.fcm.isConfigured,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/setup', authRateLimiter, async (req, res, next) => {
  try {
    const body = setupSchema.parse(req.body);

    if (!(await isAdminSetupRequired())) {
      return res.status(403).json({
        error: 'Initial admin setup is already complete. Public registration is disabled.',
      });
    }
    const recoveryKey = formatRecoveryKey();
    const passwordHash = await bcrypt.hash(body.password, 12);
    const recoveryKeyHash = await bcrypt.hash(recoveryKey, 12);
    const now = nowISO();
    const admin = await createInitialAdmin({ name: body.name, username: body.username, email: body.email, passwordHash, recoveryKeyHash, businessName: body.businessName, now, ipAddress: req.ip });
    let demoLoaded = false;
    if (body.loadDemoData) {
      try { demoLoaded = (await seedMongoDemoData(admin.id)).seeded; } catch { demoLoaded = false; }
    }
    const session = await createSessionAndSetCookie(req, res, admin.id);
    const responsePayload: { admin: typeof admin; recoveryKey: string; expiresAt: string; demoLoaded: boolean; demoWarning?: string; token?: string } = {
      admin,
      recoveryKey,
      expiresAt: session.expiresAt,
      demoLoaded,
    };
    if (body.loadDemoData && !demoLoaded) responsePayload.demoWarning = 'Owner setup succeeded, but demo records could not be loaded. Retry from Settings.';
    if (req.get('x-client-type') === 'desktop-native') {
      responsePayload.token = session.rawToken;
    }

    res.status(201).json(responsePayload);
  } catch (err) {
    next(err);
  }
});

router.post('/login', authRateLimiter, async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const ident = body.identifier.toLowerCase();

    const admin = await verifyAdminCredentials(ident, body.password);
    if (!admin) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    await recordAdminLogin(admin.id, nowISO(), deriveDeviceLabel(req.get('user-agent')), req.ip);
    const session = await createSessionAndSetCookie(req, res, admin.id);

    const payload: { admin: typeof admin; expiresAt: string; token?: string } = { admin, expiresAt: session.expiresAt };
    if (req.get('x-client-type') === 'desktop-native') {
      payload.token = session.rawToken;
    }
    res.json(payload);
  } catch (err) {
    next(err);
  }
});

router.post('/logout', async (req, res, next) => {
  try {
    const rawToken = extractTokenFromRequest(req);
    if (rawToken) {
      await revokeAdminSessionByTokenHash(hashSessionToken(rawToken), nowISO());
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get('/me', requireAdmin, async (req, res, next) => {
  try {
    const sessions = await listAdminSessions(req.admin!.id, nowISO());
    res.json({
      admin: req.admin,
      sessions: sessions.map(s => ({
        ...s,
        isCurrent: s.id === req.admin!.sessionId,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/change-password', requireAdmin, async (req, res, next) => {
  try {
    const body = changePasswordSchema.parse(req.body);
    const valid = await verifyCurrentAdminPassword(req.admin!.id, body.currentPassword);
    if (!valid) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    const newHash = await bcrypt.hash(body.newPassword, 12);
    await changeAdminPassword(req.admin!.id, newHash, req.admin!.sessionId, body.revokeOtherSessions !== false, nowISO());

    res.json({ ok: true, message: 'Password updated successfully.' });
  } catch (err) {
    next(err);
  }
});

router.post('/regenerate-recovery-key', requireAdmin, async (req, res, next) => {
  try {
    const { currentPassword } = z.object({ currentPassword: z.string().min(1) }).parse(req.body);
    const ok = await verifyCurrentAdminPassword(req.admin!.id, currentPassword);
    if (!ok) return res.status(400).json({ error: 'Incorrect password' });

    const newKey = formatRecoveryKey();
    const newHash = await bcrypt.hash(newKey, 12);
    await setRecoveryKeyHash(req.admin!.id, newHash, nowISO());
    res.json({ recoveryKey: newKey });
  } catch (err) {
    next(err);
  }
});

router.post('/forgot-password', authRateLimiter, async (req, res, next) => {
  try {
    const body = forgotPasswordSchema.parse(req.body);
    const ident = body.identifier.toLowerCase();
    const admin = await findAdminRecoveryIdentity(ident);

    if (body.method === 'email') {
      if (!env.smtp.isConfigured) {
        return res.status(400).json({
          error: 'SMTP email delivery is not configured on this server. Use your Master Recovery Key instead.',
          smtpConfigured: false,
        });
      }
      if (admin) {
        const rawReset = generateOpaqueToken(24);
        const resetHash = hashSessionToken(rawReset);
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
        await issueAdminResetToken(admin.id, resetHash, expiresAt);

        const transporter = nodemailer.createTransport({
          host: env.smtp.host,
          port: env.smtp.port,
          secure: env.smtp.secure,
          auth: { user: env.smtp.user, pass: env.smtp.pass },
        });
        await transporter.sendMail({
          from: env.smtp.from,
          to: admin.email,
          subject: 'Prisha Production — Password Reset Code',
          text: `Hello ${admin.name},\n\nUse this one-time reset code within 15 minutes:\n\n${rawReset}\n\nIf you did not request this, secure your account immediately.`,
        });
      }
      return res.json({
        ok: true,
        message: 'If a matching admin email exists, a reset code has been dispatched.',
      });
    }

    // Recovery Key verification -> issues short-lived reset token
    if (!body.recoveryKey) {
      return res.status(400).json({ error: 'Master Recovery Key is required' });
    }
    const verified = await verifyAdminRecoveryKey(ident, body.recoveryKey);
    if (!verified) {
      return res.status(401).json({ error: 'Invalid account identifier or recovery key' });
    }

    const rawReset = generateOpaqueToken(24);
    const resetHash = hashSessionToken(rawReset);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    await issueAdminResetToken(verified.adminId, resetHash, expiresAt);
    res.json({ ok: true, resetToken: rawReset, expiresAt });
  } catch (err) {
    next(err);
  }
});

router.post('/reset-password', authRateLimiter, async (req, res, next) => {
  try {
    const body = resetPasswordSchema.parse(req.body);
    let adminId: string | undefined;

    if (body.resetToken) {
      const tokenHash = hashSessionToken(body.resetToken);
      const admin = await findAdminByValidResetHash(tokenHash, nowISO());
      adminId = admin?.id;
      if (!adminId) {
        return res.status(400).json({ error: 'Reset token is invalid or expired' });
      }
    } else if (body.identifier && body.recoveryKey) {
      const ident = body.identifier.toLowerCase();
      const verified = await verifyAdminRecoveryKey(ident, body.recoveryKey);
      adminId = verified?.adminId;
      if (!adminId) {
        return res.status(401).json({ error: 'Invalid identifier or recovery key' });
      }
    } else {
      return res.status(400).json({ error: 'Provide either a valid reset token or identifier + recovery key' });
    }

    const newHash = await bcrypt.hash(body.newPassword, 12);
    await resetAdminPassword(adminId!, newHash, nowISO());

    clearSessionCookie(req, res);
    res.json({ ok: true, message: 'Password has been reset. Please sign in with your new password.' });
  } catch (err) {
    next(err);
  }
});

router.post('/sessions/:id/revoke', requireAdmin, async (req, res, next) => {
  try {
    const sessionId = String(req.params.id);
    await revokeAdminSession(req.admin!.id, sessionId, nowISO());
    if (sessionId === req.admin!.sessionId) {
      clearSessionCookie(req, res);
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
