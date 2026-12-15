# Prisha Production — Production Maintenance & Operations Guide

## 1. Daily & Weekly Operational Checks

- **Health Endpoint:** Check `GET https://<backend-origin>/api/system/health` -> expect HTTP `200`, `"status": "healthy"`, `"database": { "ok": true, "ping": true }`, `"gridfs": { "ok": true, "bucketName": "prisha_files" }`. *(Note: On Render Free plan, first request after 15+ minutes idle experiences ~30–60s cold start.)*
- **Error Logs:** Monitor Render Web Service Logs; application errors and startup diagnostics are sanitized (`classifyMongoConnectionError`) and never log `MONGODB_URI`, passwords, or session secrets.
- **Sessions:** Revoke stale admin sessions anytime under **Settings → Active Sessions** (`POST /api/auth/sessions/:id/revoke`).

---

## 2. Backup & Disaster Recovery Routine

1. Navigate to **Settings → Backup & Recovery** (Admin-only) and download a **Backup v2 (JSON + GridFS Binaries)** regularly (weekly or before major updates).
2. Store downloaded backup files in an encrypted private folder/drive (backups exclude password hashes/sessions/device tokens, but contain business records and attachments).
3. Verify backup integrity with **Validate / Dry Run** before any restore. Restores require explicit confirmation (`RESTORE_MONGODB_BACKUP`) and matching `admin` IDs on the target database.
4. *(Size Boundary)* Backup v2 upload/restore limit is bounded at `50 MB` (`32 MB` raw recommended); if binary GridFS attachments grow larger, archive/clean old unused attachments via dry-run orphan inspection (`GET /api/system/files/orphans`) before exceeding bounds.

---

## 3. Rotating Secrets or Updating Credentials

- **Session/Cookie Secrets (Render):** Rotate `SESSION_SECRET` / `COOKIE_SECRET` in Render Environment Settings (both must be distinct, 32+ characters). Existing browser & desktop sessions will cleanly require fresh sign-in.
- **MongoDB Password Rotation:** Update password in MongoDB Atlas → Database Access, URL-encode special characters, update `MONGODB_URI` in Render (API & Worker if active), and confirm `/api/system/health` returns `200`.

---

## 4. Background Worker & Notification Limitations (Free vs. Paid)

- While running on Render **Free** Web Service only:
  - In-app notifications and interactive order/payment checks work whenever the API is active.
  - Continuous unattended reminder sweeps (`npm run worker:mongodb`) and background FCM outbox retries do **not** run while Render sleeps and no Worker instance exists.
- To enable continuous reminders later:
  1. Provision a Render **Background Worker** (`rootDir: backend`, `buildCommand: npm ci && npm run build`, `startCommand: npm run worker:mongodb`) with the same `MONGODB_URI`, secrets, and `FCM_*` variables.
  2. Configure optional `FCM_*` (server) + `VITE_FIREBASE_*` (Vercel) variables and `SMTP_*` (Render API) variables.

---

## 5. Deferred Testing & Pre-Scale Optimizations

- **Deferred Live Integration Suite:** When ready to verify real Atlas transactions/GridFS/DR end-to-end cleanly, set up a restricted `prisha_production_test_main` / `prisha_production_test_restore` Atlas user per `docs/PHASE_9_TESTING_GUIDE.md` and run `npm --prefix backend run test:integration`.
- **Desktop Toolchain Maintenance:** Periodically update `desktop/package.json` `electron-builder` when upstream patches resolve the dev-only `tar`/`glob`/`minimatch` chain, then run `npm --prefix desktop test` and `npm --prefix desktop run build:win`.

---

## 6. Emergency Rollback Procedure

- **Frontend (Vercel):** In Vercel → **Deployments**, click **Promote to Production** on the previous known-good deployment.
- **Backend (Render):** In Render → **Events / Deploys**, select the previous stable commit and click **Rollback / Manual Deploy**.
- **Database:** Keep `prisha_production` untouched (never run destructive drops/seeds). If recovery from data corruption is needed, verify Backup v2 via dry-run first on a staging target before restoring.
