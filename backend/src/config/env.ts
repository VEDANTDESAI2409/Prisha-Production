import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { resolveMongoConfig } from '../db/mongo/config';
import { loadProjectEnv } from './loadEnv';

// Enforce Asia/Kolkata timezone globally
process.env.TZ = process.env.TZ || 'Asia/Kolkata';

const BACKEND_ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = path.join(BACKEND_ROOT, 'data');
const UPLOADS_DIR = path.join(BACKEND_ROOT, 'uploads');

loadProjectEnv({ backendRoot: BACKEND_ROOT });

function ensureRuntimeSecrets(): { sessionSecret: string; cookieSecret: string } {
  if (process.env.NODE_ENV === 'production') {
    const sessionSecret = process.env.SESSION_SECRET || '';
    const cookieSecret = process.env.COOKIE_SECRET || '';
    if (sessionSecret.length < 32 || cookieSecret.length < 32 || sessionSecret === cookieSecret) {
      throw new Error('Production requires distinct SESSION_SECRET and COOKIE_SECRET values of at least 32 characters.');
    }
    return { sessionSecret, cookieSecret };
  }
  if (process.env.SESSION_SECRET && process.env.COOKIE_SECRET) {
    return {
      sessionSecret: process.env.SESSION_SECRET,
      cookieSecret: process.env.COOKIE_SECRET,
    };
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const secretFile = path.join(DATA_DIR, '.runtime-secret');
  if (fs.existsSync(secretFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(secretFile, 'utf8'));
      if (parsed.sessionSecret && parsed.cookieSecret) {
        return {
          sessionSecret: process.env.SESSION_SECRET || parsed.sessionSecret,
          cookieSecret: process.env.COOKIE_SECRET || parsed.cookieSecret,
        };
      }
    } catch {
      // regenerate below if corrupted
    }
  }
  const generated = {
    sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(48).toString('hex'),
    cookieSecret: process.env.COOKIE_SECRET || crypto.randomBytes(48).toString('hex'),
  };
  fs.writeFileSync(secretFile, JSON.stringify(generated, null, 2), { mode: 0o600 });
  return generated;
}

const runtimeSecrets = ensureRuntimeSecrets();

function parseCookieSameSite(rawValue: string | undefined): 'lax' | 'strict' | 'none' | null {
  const normalized = (rawValue || '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'lax' || normalized === 'strict' || normalized === 'none') {
    return normalized;
  }
  throw new Error('COOKIE_SAME_SITE must be one of: lax, strict, none.');
}

function validateCookieDomain(domain: string): void {
  if (!domain) return;
  if (/[:/\s*?]|^https?:\/\//i.test(domain)) {
    throw new Error('COOKIE_DOMAIN must be a hostname or dot-prefixed domain (for example .yourdomain.com) without scheme or port.');
  }
  const bare = domain.startsWith('.') ? domain.slice(1) : domain;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(bare)) {
    throw new Error('COOKIE_DOMAIN must be a valid multi-label domain name.');
  }
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 5000),
  host: process.env.HOST || '0.0.0.0',
  tz: process.env.TZ || 'Asia/Kolkata',
  backendRoot: BACKEND_ROOT,
  dataDir: DATA_DIR,
  uploadsDir: UPLOADS_DIR,
  sessionSecret: runtimeSecrets.sessionSecret,
  cookieSecret: runtimeSecrets.cookieSecret,
  cookieDomain: (process.env.COOKIE_DOMAIN || '').trim(),
  cookieSameSite: parseCookieSameSite(process.env.COOKIE_SAME_SITE),
  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS || 168),
  corsOrigin: (process.env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean),
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'Prisha Production <no-reply@prishaproduction.local>',
    isConfigured: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
  },
  fcm: {
    projectId: process.env.FCM_PROJECT_ID || '',
    clientEmail: process.env.FCM_CLIENT_EMAIL || '',
    privateKey: (process.env.FCM_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    isConfigured: Boolean(process.env.FCM_PROJECT_ID && process.env.FCM_CLIENT_EMAIL && process.env.FCM_PRIVATE_KEY),
  },
};

export function validateProductionEnvironment(): void {
  if (env.nodeEnv !== 'production') return;
  resolveMongoConfig();
  validateCookieDomain(env.cookieDomain);
  if (!env.corsOrigin.length) throw new Error('Production requires an explicit HTTPS CORS_ORIGIN allowlist.');
  for (const origin of env.corsOrigin) {
    let parsed: URL;
    try { parsed = new URL(origin); } catch { throw new Error('Production CORS_ORIGIN contains an invalid origin.'); }
    if (parsed.protocol !== 'https:' || parsed.origin !== origin) throw new Error('Production CORS_ORIGIN entries must be HTTPS origins without paths.');
  }
  const smtpConfigured = Boolean(env.smtp.host || env.smtp.user || env.smtp.pass);
  if (smtpConfigured && !env.smtp.isConfigured) throw new Error('SMTP configuration is incomplete.');
  validateWorkerEnvironment();
}

export function validateWorkerEnvironment(): void {
  if (env.nodeEnv !== 'production') return;
  resolveMongoConfig();
  const fcmConfigured = Boolean(env.fcm.projectId || env.fcm.clientEmail || env.fcm.privateKey);
  if (fcmConfigured && !env.fcm.isConfigured) throw new Error('FCM configuration is incomplete.');
}

fs.mkdirSync(env.dataDir, { recursive: true });
fs.mkdirSync(env.uploadsDir, { recursive: true });
