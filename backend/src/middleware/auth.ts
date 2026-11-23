import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { validateAdminSession } from '../db/mongo/domains/authentication';
import { defaultMongoDomainStore } from '../db/mongo/domains/common';
import type { AdminSessionDocument } from '../db/mongo/domains/models';
import { nowISO } from '../utils/dates';

export const SESSION_COOKIE_NAME = 'prisha_sid';

export interface AuthenticatedAdmin {
  id: string;
  name: string;
  username: string;
  email: string;
  role: string;
  sessionId: string;
}

declare global {
  namespace Express {
    interface Request {
      admin?: AuthenticatedAdmin;
    }
  }
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHmac('sha256', env.sessionSecret).update(rawToken).digest('hex');
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function isRequestHttps(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.get('x-forwarded-proto');
  if (proto && proto.split(',')[0].trim().toLowerCase() === 'https') return true;
  return false;
}

export function setSessionCookie(req: Request, res: Response, rawToken: string, expiresAtDate: Date) {
  const https = isRequestHttps(req);
  const cookieOpts: any = {
    httpOnly: true,
    secure: https,
    sameSite: https ? 'none' : 'lax',
    expires: expiresAtDate,
    path: '/',
  };
  if (https) {
    cookieOpts.partitioned = true;
  }
  res.cookie(SESSION_COOKIE_NAME, rawToken, cookieOpts);
}

export function clearSessionCookie(req: Request, res: Response) {
  const https = isRequestHttps(req);
  const cookieOpts: any = {
    httpOnly: true,
    secure: https,
    sameSite: https ? 'none' : 'lax',
    path: '/',
  };
  if (https) {
    cookieOpts.partitioned = true;
  }
  res.clearCookie(SESSION_COOKIE_NAME, cookieOpts);
}

export function extractTokenFromRequest(req: Request): string | null {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (cookieToken && typeof cookieToken === 'string') return cookieToken;

  const authHeader = req.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  return null;
}

export function deriveDeviceLabel(userAgent?: string): string {
  if (!userAgent) return 'Unknown Device';
  const ua = userAgent.toLowerCase();
  const os = ua.includes('android')
    ? 'Android'
    : ua.includes('iphone') || ua.includes('ipad')
    ? 'iOS'
    : ua.includes('windows')
    ? 'Windows'
    : ua.includes('mac os')
    ? 'macOS'
    : ua.includes('linux')
    ? 'Linux'
    : 'Device';
  const browser = ua.includes('edg')
    ? 'Edge'
    : ua.includes('chrome')
    ? 'Chrome'
    : ua.includes('firefox')
    ? 'Firefox'
    : ua.includes('safari')
    ? 'Safari'
    : ua.includes('electron')
    ? 'Desktop App'
    : 'Browser';
  return `${browser} on ${os}`;
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  try {
    const rawToken = extractTokenFromRequest(req);
    if (!rawToken) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const tokenHash = hashSessionToken(rawToken);
    const now = nowISO();
    const activeSession = await defaultMongoDomainStore.database().collection<AdminSessionDocument>('admin_sessions').findOne({ token_hash: tokenHash, revoked_at: null });
    const wasExpired = Boolean(activeSession && activeSession.expires_at <= now);
    const session = await validateAdminSession(tokenHash, now);
    if (!session) {
      if (wasExpired) {
        clearSessionCookie(req, res);
        return res.status(401).json({ error: 'Session expired. Please sign in again.' });
      }
      return res.status(401).json({ error: 'Invalid or revoked session' });
    }
    if (session.admin.role !== 'OWNER_ADMIN') {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    req.admin = {
      ...session.admin,
      sessionId: session.session.id,
    };

    next();
  } catch (err) {
    next(err);
  }
}
