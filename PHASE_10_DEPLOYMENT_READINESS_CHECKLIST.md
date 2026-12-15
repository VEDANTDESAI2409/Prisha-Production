# Prisha Production — Phase 10 Deployment Readiness Checklist

> **Status:** Preparation checklist only. Do **not** deploy, alter DNS, or modify production infrastructure until open Phase 9 blockers (live isolated `MONGODB_TEST_URI` integration execution and hosting topology confirmation) are resolved.

---

## 1. MongoDB Atlas Prerequisites

- [x] Official MongoDB Node.js driver only (zero SQLite runtime dependency).
- [x] MongoDB GridFS (`prisha_files` bucket) replaces local ephemeral disk uploads.
- [x] Atlas replica set confirmed (`8.0.40-patch-1d3ae863dea`, `transactionsSupported: true`).
- [x] Non-destructive GridFS and business index definitions present (`missingIndexes: 0` on existing dev/prod DB).
- [ ] **Owner Action (Required before Phase 10):** Run `npm --prefix backend run test:integration` with an isolated `MONGODB_TEST_URI` (`prisha_production_test_*` user/DB) to verify end-to-end real Atlas writes, transactions, GridFS restore, and worker execution.
- [ ] **Staging Validation:** Run `npm --prefix backend run mongodb:validate -- --apply-indexes --probe-write --probe-transactions` against staging (or verify `schema_migrations` collection presence if migrating).
- [ ] **Network Access:** Restrict Atlas Network Access to Render egress IPs (or explicit approved CIDR ranges) — never leave permanent unrestricted `0.0.0.0/0` without Atlas credentials rotation and firewall review.

---

## 2. Backend API Service (Render Web Service — `render.yaml`)

- **Root Directory:** `backend`
- **Build Command:** `npm ci && npm run build`
- **Start Command:** `npm start` (`node dist/index.js`)
- **Health Check:** `/api/system/health` (`200` when MongoDB + GridFS are healthy, `503` otherwise)
- **Required Environment Variables:**
  - `NODE_ENV=production`
  - `TZ=Asia/Kolkata`
  - `MONGODB_URI=<atlas-srv-uri>` *(same DB target as worker)*
  - `MONGODB_DB_NAME=prisha_production` *(if omitted in URI path)*
  - `SESSION_SECRET` *(auto-generated 32+ chars in `render.yaml`)*
  - `COOKIE_SECRET` *(distinct auto-generated 32+ chars in `render.yaml`)*
  - `CORS_ORIGIN=<https://your-frontend-origin>` *(exact HTTPS origins without paths)*
  - `SESSION_TTL_HOURS=168`
- **Optional Email Recovery Variables (API):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
- **Graceful Shutdown:** Verified `SIGTERM`/`SIGINT` drains HTTP requests before closing MongoDB (`maxShutdownDelaySeconds: 120`).

---

## 3. Background Worker Service (Render Worker — `render.yaml`)

- **Root Directory:** `backend`
- **Build Command:** `npm ci && npm run build`
- **Start Command:** `npm run worker:mongodb` (`node dist/worker.js`)
- **Required Environment Variables:** `NODE_ENV=production`, `TZ=Asia/Kolkata`, `MONGODB_URI`, `SESSION_SECRET`, `COOKIE_SECRET`
- **Optional FCM Push Variables:** `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`
- **Hosting Requirement Note:** Render Web Free tier sleeps and Render **Background Workers require a paid worker plan** for continuous background execution of scheduled reminders and notification outbox sweeps (`generateMongoOperationalReminders`, `processNextMongoReminder`, `dispatchNextMongoNotification`). Confirm plan tier with owner before deploying `prisha-production-worker`.

---

## 4. Frontend Hosting (Vercel — `frontend/vercel.json`)

- **Root Directory:** `frontend`
- **Framework / Build:** Vite (`npm run build` → `dist`)
- **SPA Rewrite:** Configured in `frontend/vercel.json` (`/(.*) → /index.html`).
- **Service Worker (`frontend/public/sw.js`):** Deliberately bypasses `/api` and non-GET requests so protected responses are never cached in browser CacheStorage.
- **Required Environment Variables (Vercel):**
  - **Option A (Recommended — Custom Subdomains):** Set `VITE_API_BASE_URL=https://api.<yourdomain>` on Vercel; set `COOKIE_DOMAIN=.<yourdomain>`, `COOKIE_SAME_SITE=lax`, `CORS_ORIGIN=https://app.<yourdomain>` on Render.
  - **Option B (Vercel `/api/*` Proxy Rewrite):** Add `{ "source": "/api/(.*)", "destination": "https://<render-api>.onrender.com/api/$1" }` before the SPA fallback in `frontend/vercel.json`, leave `VITE_API_BASE_URL` blank, and set `COOKIE_SAME_SITE=lax` + `CORS_ORIGIN=https://<your-vercel-domain>` on Render.
  - *(Avoid unproxied `.vercel.app` ↔ `.onrender.com` cross-site cookies without Option A or B due to Safari ITP / Firefox ETP third-party cookie blocking.)*
- **Optional Web Push Variables:** `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_VAPID_KEY`.

---

## 5. Electron Desktop Hosted Configuration

- **Security Controls Preserved:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `safeStorage` token encryption, origin-scoped Bearer injection (`/api/*` only), navigation & download allowlisting.
- **Hosted Connection:** Launch `Prisha Production` → enter Vercel App URL and Render API URL (or same custom/proxied URL if using Vercel `/api/*` rewrite) in `connect.html`.
- **Signing Status:** Windows artifacts (`Prisha Production-Setup-1.0.0.exe`, `Prisha Production-Portable-1.0.0.exe`) are currently **unsigned** (SmartScreen warning expected unless code-signing certificate is provisioned later).

---

## 6. Security, Backups & Monitoring Verification

- **Audits:** Root (`0`), Backend (`0`), Frontend (`0`), Desktop Prod (`0`), Desktop Dev/Build Toolchain (`12`: `1 high` in `tar`, `11 moderate` in `glob`/`minimatch`/`rimraf`/`electron-builder` chain — see Phase 9 Report Section 17).
- **Pre-Cutover Backup:** Export a verified Backup v2 JSON (includes GridFS binaries + SHA-256 manifest, up to `50 MB` upload / `32 MB` raw limit) before making any production changes.
- **Monitoring:** Configure uptime checks against `GET /api/system/health` (`200` + `database.ok: true` + `gridfs.ok: true`).

---

## 7. Recommended Phase 10 Rollout & Rollback Order

1. Complete isolated `MONGODB_TEST_URI` integration validation (`test:integration`) in Phase 9/pre-10.
2. Provision Atlas network allowlist and confirm domain/proxy choice (Option A or Option B).
3. Deploy Render `prisha-production-api`, verify `GET /api/system/health` (`200`).
4. Deploy Render `prisha-production-worker` on an active always-on worker plan.
5. Deploy Vercel `frontend`, verify HTTPS login, CSRF/CORS, GridFS upload/download, and PDF/XLSX exports.
6. Verify Electron desktop connection against hosted HTTPS URLs.
7. **Rollback Plan:** Disable Vercel deployment alias / revert `render.yaml` deploy, retain existing Atlas data intact (never run destructive migrations without verified Backup v2 export).
