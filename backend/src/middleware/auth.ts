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

function getEffectiveRequestOrigin(req: Request): string | null {
  const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (!host) return null;
  return `${isRequestHttps(req) ? 'https' : 'http'}://${host}`;
}

export function resolveSessionCookieOptions(req: Request): {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax' | 'strict' | 'none';
  path: '/';
  domain?: string;
  partitioned?: true;
} {
  const https = isRequestHttps(req);
  let sameSite: 'lax' | 'strict' | 'none';

  if (env.cookieSameSite) {
    sameSite = !https && env.cookieSameSite === 'none' ? 'lax' : env.cookieSameSite;
  } else if (env.cookieDomain) {
    // Subdomain sharing under one registrable domain is first-party / same-site
    sameSite = 'lax';
  } else if (!https) {
    sameSite = 'lax';
  } else {
    const reqOrigin = req.get('origin');
    const serverOrigin = getEffectiveRequestOrigin(req);
    sameSite = !reqOrigin || (serverOrigin !== null && reqOrigin === serverOrigin) ? 'lax' : 'none';
  }

  const cookieOpts: {
    httpOnly: true;
    secure: boolean;
    sameSite: 'lax' | 'strict' | 'none';
    path: '/';
    domain?: string;
    partitioned?: true;
  } = {
    httpOnly: true,
    secure: https,
    sameSite,
    path: '/',
  };

  if (env.cookieDomain) {
    cookieOpts.domain = env.cookieDomain;
  }
  if (https && sameSite === 'none' && !env.cookieDomain) {
    cookieOpts.partitioned = true;
  }
  return cookieOpts;
}

export function setSessionCookie(req: Request, res: Response, rawToken: string, expiresAtDate: Date) {
  const cookieOpts = resolveSessionCookieOptions(req);
  res.cookie(SESSION_COOKIE_NAME, rawToken, { ...cookieOpts, expires: expiresAtDate });
}

export function clearSessionCookie(req: Request, res: Response) {
  const cookieOpts = resolveSessionCookieOptions(req);
  res.clearCookie(SESSION_COOKIE_NAME, cookieOpts);
}

export function csrfOriginGuard(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }
  const hasCookieToken = Boolean(req.cookies?.[SESSION_COOKIE_NAME]);
  const authHeader = req.get('authorization');
  const usesBearer = Boolean(authHeader && authHeader.startsWith('Bearer ') && authHeader.slice(7).trim());
  if (!hasCookieToken || usesBearer) {
    return next();
  }

  const origin = req.get('origin');
  const fetchSite = (req.get('sec-fetch-site') || '').toLowerCase();
  const serverOrigin = getEffectiveRequestOrigin(req);

  if (origin) {
    const allowed =
      (serverOrigin !== null && origin === serverOrigin) ||
      env.corsOrigin.includes(origin) ||
      (env.nodeEnv !== 'production' && (env.corsOrigin.length === 0 || origin.endsWith('.e2b.app')));
    if (!allowed) {
      return res.status(403).json({ error: 'Cross-site request rejected by CSRF origin check.' });
    }
    return next();
  }

  if (fetchSite === 'cross-site') {
    return res.status(403).json({ error: 'Cross-site cookie mutation rejected.' });
  }
  return next();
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
