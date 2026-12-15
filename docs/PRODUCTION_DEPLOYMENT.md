# Production Deployment Preparation

This repository is prepared for a Render API and worker, a Vercel static frontend, a Windows Electron desktop wrapper, and MongoDB Atlas (database + GridFS). The checked-in configuration does not deploy services or run migrations. Render Blueprint auto-deploy is disabled until the owner reviews the service setup.

## Render services

`render.yaml` defines two services with `backend/` as the root directory:

- `prisha-production-api`: `npm ci && npm run build`, then `npm start`. It listens on Render's assigned `PORT` and uses `/api/system/health` as a database + GridFS readiness check. MongoDB/index/GridFS initialization completes before the listener opens.
- `prisha-production-worker`: `npm ci && npm run build`, then `npm run worker:mongodb`. It is a background worker with no public HTTP endpoint. It claims leased reminder and notification work; the API does not start a second worker. Leave it at one instance unless queue lease and sweep behavior are reviewed for the desired concurrency.

The Blueprint generates separate session and cookie secrets for each process and asks for the Mongo URI and API CORS origin through Render's secret prompt. Enter the same Mongo URI for both services. Do not store secrets in the Blueprint. Optional SMTP variables belong on the API; optional FCM server variables belong on the worker (and API only if an API feature directly needs them).

The health endpoint responds `200` only when MongoDB is reachable and `503` otherwise. It returns readiness and integration configuration state, never credentials. The API sets Express `trust proxy` to one proxy hop and marks session cookies `Secure` when the request is HTTPS. Browser cookies are `HttpOnly` and environment-aware:

- **Same-origin / Vercel `/api/*` proxy or custom subdomain sharing (`COOKIE_DOMAIN=.yourdomain.com`, `COOKIE_SAME_SITE=lax`):** First-party cookies without `Partitioned` CHIPS restrictions, avoiding Safari/Firefox third-party cookie blocks.
- **Separate origins without proxy:** HTTPS requests receive `SameSite=None; Secure; Partitioned`; state-changing cookie requests are additionally guarded by `csrfOriginGuard` (`Origin` / `Sec-Fetch-Site` validation).
- **Frontend authenticated downloads:** All report exports, backups, order templates, attachments, and expense receipts use `downloadFile()` (`fetch` with `credentials: 'include'` + `Blob` object URLs), eliminating cross-origin `<a href>` top-level navigation 401 failures.
- **CORS:** Production requires an explicit HTTPS `CORS_ORIGIN` allowlist without wildcard credentialed origins.

## Vercel frontend & cookie/CORS topology

Set the Vercel project's Root Directory to `frontend`. `frontend/vercel.json` uses `npm run build`, `dist`, and an SPA fallback rewrite. The existing service worker remains at `/sw.js`, retains the web app shell, and deliberately does not cache API requests.

Set `VITE_API_BASE_URL` in Vercel's Production environment to the Render API origin (origin only, with no `/api` suffix), once Render creates it, unless you proxy `/api/*` through Vercel.

**Recommended domain setup:** Use custom frontend and API hostnames under the same registrable domain (such as `app.yourdomain.com` and `api.yourdomain.com`), set `COOKIE_DOMAIN=.yourdomain.com`, `COOKIE_SAME_SITE=lax`, and set `CORS_ORIGIN=https://app.yourdomain.com`. Generated `onrender.com` and `vercel.app` defaults are cross-site domains where modern browsers (Safari ITP, Firefox ETP) may block third-party cookies even with `SameSite=None`. Alternatively, if keeping `.vercel.app` without a custom domain, add a `{ "source": "/api/(.*)", "destination": "https://<your-render-service>.onrender.com/api/$1" }` rewrite in `frontend/vercel.json`, set `COOKIE_SAME_SITE=lax` on Render, and leave `VITE_API_BASE_URL` blank so browser requests stay first-party same-origin.

## Electron desktop configuration

The Electron wrapper (`desktop/`) supports both single-origin setups (local `http://127.0.0.1:5000` or proxied Vercel) and split-origin deployments (Vercel frontend URL + Render API URL). In `connect.html`, enter the Frontend/App URL and (when frontend and API use separate hosts without an `/api` proxy) the Backend API URL. `PRISHA_APP_URL` and `PRISHA_API_URL` may also be supplied via environment variables. Electron passes runtime `apiUrl` directly to the frontend via preload IPC (`getConfigSync` / `getConfig`) and scopes OS-encrypted (`safeStorage`) `X-Client-Type: desktop-native` + `Authorization: Bearer` authentication strictly to the configured API origin (`/api/*`), without exposing tokens in renderer globals or `localStorage`.

## Environment variables used by the application

Required for the Render API and worker:

- `MONGODB_URI`: Atlas URI, with the database path (or `MONGODB_DB_NAME`) and access limited to the deployment. The same target is required on both services.
- `NODE_ENV=production`.
- `SESSION_SECRET` and `COOKIE_SECRET`: distinct random values, each at least 32 characters. Render generates these for each service.
- `CORS_ORIGIN`: comma-separated exact origins; production requires HTTPS origins without paths. Set this on the API (not required on the background worker).
- `PORT`: assigned by Render; do not set a conflicting fixed port.

Optional backend variables actually used in code:

- `MONGODB_DB_NAME`: explicit MongoDB database name override (defaults to URI path or `prisha_production`).
- `MONGODB_DNS_SERVERS`: optional comma-separated DNS server IPs for `mongodb+srv://` lookups (automatically falls back from Windows loopback-only c-ares `127.0.0.1` to active OS interface DNS or `1.1.1.1,8.8.8.8` when SRV resolution returns `ECONNREFUSED`).
- Local `.env` loading (`backend/src/config/loadEnv.ts`): both backend/worker entry points and `backend/src/db/migration/cli.ts` (`mongodb:validate`) share centralized loading from `backend/.env` and repo-root `.env` regardless of working directory, without overriding non-empty deployment environment variables or mutating `process.env` inside automated test runners (`NODE_ENV=test` / `NODE_TEST_CONTEXT`).
- `COOKIE_DOMAIN`: optional domain attribute (for example `.yourdomain.com`) for first-party subdomain cookie sharing.
- `COOKIE_SAME_SITE`: optional `lax` | `strict` | `none` override (`lax` recommended for Vercel `/api/*` proxy or custom subdomains).
- `HOST` (defaults to `0.0.0.0`), `TZ` (defaults to `Asia/Kolkata`), and `SESSION_TTL_HOURS` (defaults to `168`).
- SMTP recovery: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
- FCM worker delivery: `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`.

Optional Vercel frontend variables actually used in code:

- `VITE_API_BASE_URL`: Render API origin; required for a deployed static frontend unless Vercel proxies `/api/*`.
- Firebase web push: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, and `VITE_FIREBASE_VAPID_KEY`.

`.env.example` contains blank secret fields and local-only placeholders. `VITE_` values are embedded in the public browser bundle; they must never contain server secrets. Do not configure migration variables in production runtime.

## File storage — MongoDB GridFS (`prisha_files`)

Order attachments and expense receipts are stored in MongoDB GridFS bucket `prisha_files` using the existing `MongoConnectionManager` and database instance (no separate external object storage provider or second database is used). Spreadsheet imports use memory storage (`backend/src/services/spreadsheetService.ts`, backed by `read-excel-file` + `fflate`).

- **Spreadsheet import/export hardening:** `uploadSpreadsheetMemory` accepts strictly `.xlsx` and `.csv` (<= 10 MB). Before parsing, `.xlsx` files undergo streaming ZIP/OOXML inspection rejecting ZIP bombs (> 30 MB total decompressed, > 15 MB per entry, > 100:1 ratio), > 250 entries, archive path traversal (`..`, `\`, absolute paths), VBA macros (`vbaProject.bin`), external links, XML DTD/XXE declarations, > 20 sheets, > 5000 rows, > 100 columns, and > 2000-character cells. CSV exports neutralize formula injection (`=`, `+`, `-`, `@`).

- **Upload validation:** Multer uses `memoryStorage` (10 MB limit). Every uploaded file is verified via magic-byte signatures, extension allowlist (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.pdf`, `.csv`, `.xls`, `.xlsx`), MIME matching, filename sanitization, and executable/HTML/script signature rejection before writing to GridFS.
- **Transactional cleanup:** If database metadata insertion fails after a GridFS upload, the newly uploaded GridFS object is automatically deleted. Deleting an order attachment removes its GridFS object.
- **Authenticated downloads:** `GET /api/system/files/:filename` requires an active admin session (`requireAdmin`) and streams GridFS content with `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Security-Policy: default-src 'none'; sandbox`, and `Content-Disposition` (`inline` for safe images/PDFs unless `?download=1`, `attachment` for spreadsheets/downloads).
- **Legacy local disk compatibility:** If a file reference is not found in GridFS, `GET /api/system/files/:filename` checks `backend/uploads/` read-only using traversal-safe path resolution. Legacy local files are never deleted automatically; migrate or back up any pre-GridFS `backend/uploads/` files before retiring a legacy host.
- **Orphan inspection:** Protected `GET /api/system/files/orphans` and `POST /api/system/files/cleanup-orphans` scan `order_attachments`, `expenses`, AND historical `expense_audit_logs` snapshots cleanly (failing closed on corrupted audit JSON), preserve recently uploaded files within the 15-minute grace window (`DEFAULT_ORPHAN_MIN_AGE_MS`), default cleanup to `dryRun: true`, and require explicit confirmation `CLEANUP_ORPHAN_GRIDFS_FILES` for deletions.

## Dependencies and verification

`npm audit` is run separately in `backend/`, `frontend/`, and `desktop/` because the root package has no workspaces.

- Run `npm run typecheck`, `npm test`, and `npm run build` from the repository root, `npm --prefix frontend test` for frontend unit checks, and `npm --prefix desktop test` / `npm --prefix desktop run pack` for Electron validation.
- Optional real MongoDB `GridFSBucket` integration check: `MONGODB_TEST_URI=<isolated-non-prod-uri> npm --prefix backend test`.
- Against a non-production Atlas replica set, run `npm --prefix backend run mongodb:validate -- --apply-indexes --probe-write --probe-transactions` to verify connectivity, permissions, business + GridFS indexes, and transaction support before production cutover.

Before production, verify these settings in a non-production Atlas database and the provider dashboards. Do not deploy until custom hostnames/CORS, Atlas cluster validation, Firebase/SMTP settings, and dependency advisories are reviewed.
