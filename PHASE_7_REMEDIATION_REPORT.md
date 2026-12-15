# PHASE 7 — PRODUCTION BLOCKER REMEDIATION REPORT
**Project:** Prisha Production (`E:\Prisha Production`)  
**Date:** 2026-12-09 (IST)  
**Scope:** Phase 7 security, cross-origin authentication, Electron multi-host Bearer auth, expense receipt hardening, GridFS backup/restore integrity, orphan cleanup safety, and deployment index validation.

---

## A. Executive Summary

Phase 7 resolved the Critical and High-priority production blockers identified during the post-Phase-6 review without altering the core stack (React 18 + Vite 6 + Tailwind 4 + Express 4 + Official MongoDB Driver + GridFS + Electron 33), preserving all existing business logic, integer-paise financial calculations, and unrelated user files (`Internship_Presentation_Omkumar_Prajapati.pptx`, `Tanish-Technology-WO-20261123-0001.pdf`).

- **Implemented locally:** Environment-aware session cookies (`COOKIE_DOMAIN`, `COOKIE_SAME_SITE`), CSRF origin/fetch-site guard (`csrfOriginGuard`), authenticated `Blob` file downloads across all 5 frontend download pages, Electron runtime `apiUrl` injection + OS-encrypted (`safeStorage`) Bearer token header scoping via main-process `webRequest`, expense receipt injection blocking + rollback + receipt removal + multipart order unlink preservation, canonical sorted-key SHA-256 backup digests, strict GridFS `fileId` + `filename` restore conflict handling, audit-aware fail-closed orphan cleanup with dry-run defaults and 15-minute grace protection, and `GRIDFS_INDEX_PLANS` integration into `mongodb:validate`.
- **Verified locally:** Typechecks pass (`backend` + `frontend`), backend tests pass (`41/41` mocked/HTTP + `1` skipped env-gated real MongoDB test), frontend tests pass (`4/4`), desktop tests pass (`5/5`), production builds succeed (`tsc` + `vite build`), and Electron unpacked Windows packaging succeeds (`electron-builder --dir`).
- **Remaining manual steps:** Real MongoDB Atlas / `GridFSBucket` integration test execution (`MONGODB_TEST_URI`), `npm --prefix backend run mongodb:validate -- --apply-indexes --probe-write --probe-transactions`, Render/Vercel custom-domain or `/api/*` proxy cutover, real browser cross-origin testing, Windows NSIS installer/GUI verification, and controlled future migrations for `exceljs@4.4.0` (`backend`) and `electron` / `electron-builder` (`desktop` `devDependencies`).

---

## B. Verified Original Blockers

| ID | Original Problem | Root Cause | Actual Code Change | Test Added | Test Result | Remaining Limitation |
|---|---|---|---|---|---|---|
| **A1** | Cross-origin CHIPS (`Partitioned`) cookies and `<a href>` download failures on `.vercel.app` + `.onrender.com` | `setSessionCookie` always set `SameSite=None; Partitioned` on HTTPS regardless of topology, `vercel.json` has no `/api/*` proxy, and 5 frontend pages used raw `<a href={apiUrl(...)}>` top-level/new-tab links that drop `vercel.app`-partitioned cookies. | Added `COOKIE_DOMAIN` & `COOKIE_SAME_SITE` validation in `backend/src/config/env.ts`, topology-aware `resolveSessionCookieOptions` + `csrfOriginGuard` in `backend/src/middleware/auth.ts` & `app.ts`, and `downloadFile()` (`fetch` + `Blob` + `URL.revokeObjectURL`) in `frontend/src/lib/api.ts` + all 5 download pages. | `Phase 7 cookie options, domain validation, CSRF origin guard, and desktop Bearer authentication` (`mongodbPhase7.test.ts`); `authenticated Blob download...` (`frontendPhase7.test.ts`) | **PASS** (mocked HTTP / `Response` tests) | True cross-browser verification against deployed Vercel + Render hosts requires manual cutover or Vercel `/api/*` proxy / custom domain (`app.*` + `api.*`). |
| **A2** | Electron split-origin `apiUrl` override ineffective & Bearer token auth unimplemented | `VITE_API_BASE_URL` was compile-time frozen in `frontend/src/lib/api.ts`; `desktop/main.js` and renderer never wired `X-Client-Type: desktop-native` or Bearer storage; `will-navigate` and `will-download` lacked strict allowlists. | Exposed synchronous/async non-secret URL config via `desktop/preload.js`, added `setRuntimeApiBaseUrl` & `syncDesktopRuntimeConfig` in `frontend/src/lib/api.ts` & `AuthContext.tsx`, stored desktop token with `safeStorage` in `desktop/main.js` (never on `window`/storage), scoped `webRequest.onBeforeSendHeaders`/`onCompleted` & `will-navigate`/`will-download` via `desktop/config.js`. | `desktop enforces runtime config fallback...` (`desktop/desktop.test.js`); `Electron bridge strips token...` (`frontendPhase7.test.ts`); desktop Bearer lifecycle (`mongodbPhase7.test.ts`) | **PASS** (unit/HTTP mocks) | Live Windows Electron GUI window + NSIS `.exe` interactive smoke test not run in headless CLI. |
| **C** | Client-supplied `receiptPath` / `receiptGridfsFileId` injection, order unlink drop on multipart edit, and missing receipt removal | `routes/expenses.ts` parsed `req.body` against a schema containing `receiptPath` & `receiptGridfsFileId`; `ExpensesPage.tsx` omitted empty `orderId` on `FormData`; `finance.ts` treated `null` via `??` as keep-previous. | Added `assertNoInjectedReceiptFields` + server-only `expenseClientSchema` in `backend/src/routes/expenses.ts`, pre-check before upload on `PUT /:id`, rollback of newly uploaded file on error, `removeReceipt` + `emptyToNull` support in `finance.ts` + `frontend/src/lib/expensePayloads.ts` + `ExpensesPage.tsx`. | `Phase 7 expense receipt security blocks injection...` (`mongodbPhase7.test.ts`); `buildExpenseSavePayload...` (`frontendPhase7.test.ts`) | **PASS** | Mocked DB; real Atlas transaction rollback checked via unit test harness. |
| **D1** | Backup v2 restore `_id` / `filename` desync | `restoreMongoBackup` called `findGridFSFile(db, { fileId, filename })`, falling back to `filename` when `_id` differed and skipping upload while inserting `file.id` references. | Split strict lookup in `backend/src/db/mongo/domains/backup.ts`: verify by `{ fileId }` first, then fail deterministically if `{ filename }` collides under a different `_id`; rollback cleans only `uploadedDuringRestore`. | `Phase 7 backup canonical determinism, filename/_id conflict safety, rollback isolation...` (`mongodbPhase7.test.ts`) | **PASS** | Cross-ID filename collisions abort safely instead of auto-renaming; requires manual cleanup of target DB first. |
| **D2** | Brittle non-canonical backup SHA-256 & undocumented 50 MB / 5 MB ceiling mismatch | `exportMongoBackup` and `validateMongoBackup` hashed uncanonicalized `JSON.stringify` on Zod-mutated objects; `/backup/json` pretty-printed JSON inflating size past `uploadBackupMemory` 50 MB cap. | Added `canonicalizeJsonValue` / `canonicalJsonStringify` + `checksumAlgorithm: 'canonical-sha256-v1'` (preserving legacy compatibility), compact JSON export in `routes/system.ts`, size limit reporting in `/backup/status`, and client-side check in `SettingsPage.tsx`. | `Phase 7 backup canonical determinism...` (`mongodbPhase7.test.ts`) | **PASS** | Logical JSON+Base64 HTTP restore ceiling remains bounded at **50 MB** (`~32 MB` raw attachments); larger datasets require MongoDB Atlas snapshots/PITR. |
| **E** | Orphan cleanup deleted `expense_audit_logs` historical receipts & lacked dry-run/grace safeguards | `findMongoOrphanGridFSFiles` scanned only `order_attachments` & `expenses`, ignoring `expense_audit_logs.previous_json`, had no grace period, and `POST /cleanup-orphans` deleted immediately. | Updated `backend/src/db/mongo/domains/files.ts` & `routes/system.ts` to scan `expense_audit_logs` (fail-closed `409` on corrupted JSON), enforce `DEFAULT_ORPHAN_MIN_AGE_MS` (15 min), default cleanup to `dryRun: true`, require `CLEANUP_ORPHAN_GRIDFS_FILES`, and write `ORPHAN_FILES_CLEANED` audit logs. | `Phase 7 orphan fail-closed checks` + `mongodbPhase6.test.ts` dry-run/confirmed assertions | **PASS** | Legacy `backend/uploads/` files are still kept untouched and not deleted by GridFS cleanup. |
| **J** | `mongodb:validate` omitted GridFS bucket indexes | `validateMongoDeployment` validated `INDEX_PLANS` only, ignoring `prisha_files.files` & `prisha_files.chunks`. | Exported `GRIDFS_INDEX_PLANS` from `backend/src/db/mongo/gridfs.ts` and validated/initialized them in `backend/src/db/mongo/deploymentValidation.ts`. | `Phase 7 deployment index validation...` (`mongodbPhase7.test.ts`) | **PASS** (mocked Db) | Live non-production Atlas validation command not executed here. |

---

## C. Files Inspected

- Backend Core & Routes: `backend/src/index.ts`, `backend/src/app.ts`, `backend/src/config/env.ts`, `backend/src/middleware/auth.ts`, `backend/src/middleware/upload.ts`, `backend/src/middleware/errorHandler.ts`, `backend/src/services/fileService.ts`, `backend/src/routes/auth.ts`, `backend/src/routes/expenses.ts`, `backend/src/routes/orders.ts`, `backend/src/routes/reports.ts`, `backend/src/routes/system.ts`, `backend/src/worker.ts`, `backend/package.json`.
- Backend MongoDB & GridFS: `backend/src/db/mongo/connection.ts`, `backend/src/db/mongo/indexes.ts`, `backend/src/db/mongo/gridfs.ts`, `backend/src/db/mongo/deploymentValidation.ts`, `backend/src/db/mongo/domains/common.ts`, `backend/src/db/mongo/domains/files.ts`, `backend/src/db/mongo/domains/finance.ts`, `backend/src/db/mongo/domains/backup.ts`, `backend/src/db/mongo/domains/orders.ts`, `backend/src/db/mongo/domains/notifications.ts`, `backend/src/db/mongo/domains/reminders.ts`, `backend/src/db/mongo/domains/system.ts`, `backend/src/db/migration/cli.ts`, `backend/node_modules/mongodb/lib/gridfs/upload.js`.
- Backend Tests: `backend/tests/mongodbInfrastructure.test.ts`, `backend/tests/mongodbBatch2.test.ts`, `backend/tests/mongodbRoutes.test.ts`, `backend/tests/mongodbPhase6.test.ts`.
- Frontend: `frontend/package.json`, `frontend/tsconfig.json`, `frontend/vite.config.ts`, `frontend/vercel.json`, `frontend/src/App.tsx`, `frontend/src/lib/api.ts`, `frontend/src/context/AuthContext.tsx`, `frontend/src/pages/LoginPage.tsx`, `frontend/src/pages/SetupPage.tsx`, `frontend/src/pages/ForgotPasswordPage.tsx`, `frontend/src/pages/ReportsPage.tsx`, `frontend/src/pages/SettingsPage.tsx`, `frontend/src/pages/OrderImportPage.tsx`, `frontend/src/pages/OrderDetailPage.tsx`, `frontend/src/pages/ExpensesPage.tsx`.
- Desktop & Infra/Docs: `desktop/package.json`, `desktop/main.js`, `desktop/config.js`, `desktop/preload.js`, `desktop/connect.html`, `desktop/desktop.test.js`, `desktop/README.md`, `.env.example`, `render.yaml`, `docs/PRODUCTION_DEPLOYMENT.md`, `docs/BACKUP_RECOVERY.md`, `.gitignore`, `package.json`.

---

## D. Files Created and Modified (Phase 7)

### Created
- `backend/tests/mongodbPhase7.test.ts` — Phase 7 backend regression suite (cookies/CSRF, desktop Bearer, expense security, canonical backup/restore rollback, orphan cleanup safety, GridFS index validation, optional real MongoDB test).
- `frontend/src/lib/expensePayloads.ts` — Shared typed builder for JSON/FormData expense creation, order unlinking, receipt replacement, and receipt removal.
- `frontend/tests/frontendPhase7.test.ts` — Frontend unit tests (runtime desktop API URL override, authenticated Blob downloads + disposition sanitization + revocation + 401 handling, token stripping, expense save payloads).
- `PHASE_7_REMEDIATION_REPORT.md` — This completion report.

### Modified
- `.env.example` — Added `COOKIE_DOMAIN` and `COOKIE_SAME_SITE` placeholders.
- `backend/package.json` — Added `tests/mongodbPhase7.test.ts` to `test:mongodb`.
- `backend/src/config/env.ts` — Added `cookieDomain` / `cookieSameSite` parsing and validation in `validateProductionEnvironment()`.
- `backend/src/middleware/auth.ts` — Added `resolveSessionCookieOptions()` and `csrfOriginGuard()`.
- `backend/src/app.ts` — Applied `csrfOriginGuard` on `/api`.
- `backend/src/routes/expenses.ts` — Blocked injected receipt fields (`400`), pre-checked expense existence on `PUT /:id` uploads, wired `removeReceipt`, preserved upload rollback.
- `backend/src/db/mongo/domains/finance.ts` — Normalized `''` to `null` for `orderId` / `description` / `notes`, added `removeReceipt` support without corrupting `previous_json` audit history.
- `backend/src/db/mongo/gridfs.ts` — Exported `GRIDFS_INDEX_PLANS` and reused in `initializeMongoGridFS()`.
- `backend/src/db/mongo/deploymentValidation.ts` — Added `GRIDFS_INDEX_PLANS` validation and `initializeMongoGridFS()` on `--apply-indexes`.
- `backend/src/db/mongo/domains/files.ts` — Added `expense_audit_logs` scanning (fail-closed), `DEFAULT_ORPHAN_MIN_AGE_MS` (15 min grace window), `inspectMongoOrphanGridFSFiles()`, non-destructive default `dryRun: true`, and `ORPHAN_CLEANUP_CONFIRMATION`.
- `backend/src/db/mongo/domains/backup.ts` — Added canonical sorted-key JSON digest (`canonical-sha256-v1`), legacy compatibility, strict `_id` vs `filename` conflict errors in `restoreMongoBackup()`, and backup size limit constants.
- `backend/src/routes/system.ts` — Compact `/backup/json` serialization, `/backup/status` limit telemetry, non-destructive `GET /files/orphans` and confirmed `POST /files/cleanup-orphans` routes.
- `backend/tests/mongodbPhase6.test.ts` — Updated orphan cleanup calls to test both dry-run/grace preservation and confirmed cleanup.
- `desktop/config.js` — Added `parseDesktopConfigContent`, `applyDesktopAuthHeaders`, `shouldClearDesktopTokenOnResponse`, `isApprovedNavigationUrl`, and `isApprovedDownloadUrl`.
- `desktop/preload.js` — Added `getConfigSync`, write-only `setAuthToken`, and `clearAuthToken` (no `getAuthToken` exposed).
- `desktop/main.js` — Added OS `safeStorage` token persistence, origin-scoped `webRequest` Bearer/header injection and 401/logout cleanup, `will-navigate` and `will-download` restrictions.
- `desktop/desktop.test.js` — Added runtime fallback, origin-scoped Bearer header, download allowlisting, navigation restriction, and 401 token expiry tests.
- `frontend/package.json` — Added `"test": "node --test tests/frontendPhase7.test.ts"`.
- `frontend/src/lib/api.ts` — Added dynamic desktop runtime API URL resolution, write-only desktop token handoff + stripping, and authenticated `Blob` `downloadFile()`.
- `frontend/src/context/AuthContext.tsx` — Synchronizes desktop runtime API URL via `syncDesktopRuntimeConfig()` prior to `/api/auth/status`.
- `frontend/src/pages/ReportsPage.tsx`, `SettingsPage.tsx`, `OrderImportPage.tsx`, `OrderDetailPage.tsx`, `ExpensesPage.tsx` — Replaced all raw `<a href={apiUrl(...)}>` downloads with `downloadFile()`, added backup upload size guard in Settings, and added receipt removal + multipart order clearing in Expenses.
- `docs/PRODUCTION_DEPLOYMENT.md`, `docs/BACKUP_RECOVERY.md`, `desktop/README.md` — Documented Phase 7 architecture, limits, and manual steps.

---

## E. Authentication and Cross-Origin Fixes

- **Environment-aware cookie policy (`resolveSessionCookieOptions`):**
  - HTTP local dev: `HttpOnly`, `Secure: false`, `SameSite: 'lax'`.
  - First-party custom subdomains (`COOKIE_DOMAIN=.yourdomain.com`) or same-origin proxy (`COOKIE_SAME_SITE=lax` or same `Origin` vs `Host`/`X-Forwarded-Host`): `HttpOnly`, `Secure: true` on HTTPS, `SameSite: 'lax'`, without `Partitioned` CHIPS isolation.
  - Cross-origin HTTPS fallback (`app.vercel.app` -> `api.onrender.com` without proxy): `HttpOnly`, `Secure: true`, `SameSite: 'none'`, `Partitioned: true`.
- **CSRF defense-in-depth (`csrfOriginGuard`):** Rejects (`403`) state-changing `/api` requests authenticated via `prisha_sid` cookie when `Origin` is outside `{serverOrigin, ...env.corsOrigin}` or `Sec-Fetch-Site: cross-site`. Bearer-authenticated native desktop calls are unaffected.
- **CORS:** Production enforces explicit HTTPS `CORS_ORIGIN` entries via `validateProductionEnvironment()`; no wildcard credentialed CORS exists.
- **Authenticated downloads (`downloadFile`):** Replaced every raw `<a href={apiUrl(...)}>` download across Reports, Settings, Order Import, Order Detail, and Expenses with credentialed `fetch()` -> `Blob` -> `URL.createObjectURL()` -> `<a download>` -> `URL.revokeObjectURL()`, keeping downloads inside the active cookie partition and attaching Electron's scoped Bearer header automatically.

---

## F. Electron API and Authentication Fixes

- **Runtime URL wiring:** `preload.js` exposes non-secret `getConfigSync()` and `getConfig()`; `api.ts` resolves `apiUrl()` dynamically from runtime Electron config before falling back to compile-time `VITE_API_BASE_URL`, allowing `connect.html` split `appUrl` + `apiUrl` setups to work without rebuilding the frontend.
- **No renderer-global tokens:** `apiRequest` passes any `token` returned on `/api/auth/login` or `/api/auth/setup` immediately into main process via write-only `window.prishaDesktop.setAuthToken(token)` and deletes `token` from the response object. No token is ever stored in `localStorage`, `sessionStorage`, React state, or `window.*`.
- **Main-process protection:** `main.js` encrypts tokens via Electron `safeStorage` (never writing plaintext tokens to disk if encryption is unavailable), injects `X-Client-Type: desktop-native` and `Authorization: Bearer` **only** when `isApprovedApiRequestUrl(url, cfg)` matches `cfg.apiUrl/api/*`, clears tokens automatically on `401` (non-`/api/auth/*`), `/api/auth/logout`, or server URL changes, restricts `will-navigate` to `appUrl` + `connect.html`, and validates downloads in `will-download`.

---

## G. Expense Receipt Security Fixes

- `routes/expenses.ts` rejects client payloads attempting to pass `receiptPath`, `receiptGridfsFileId`, `receipt_path`, or `receipt_gridfs_file_id` (`400`), permitting receipt linkage strictly via `uploadSingleFile` + `uploadValidatedFileToGridFS` (extension, MIME, size <= 10 MB, magic bytes, SHA-256).
- `PUT /api/expenses/:id` checks active expense existence before uploading to GridFS and rolls back `uploadedFileId` on any subsequent transaction or validation error without touching the original receipt.
- `finance.ts` + `expensePayloads.ts` + `ExpensesPage.tsx` support explicit receipt detachment (`removeReceipt: true`), always transmit `orderId` (`""` -> `null`) and `description` on multipart edits so clearing an order while replacing a receipt works properly, and preserve all `expense_audit_logs` snapshots cleanly.

---

## H. GridFS Backup/Restore Fixes

- **Deterministic canonical checksum:** `exportMongoBackup` sorts object keys recursively (`canonicalizeJsonValue`) and emits `checksumAlgorithm: 'canonical-sha256-v1'`. `validateMongoBackup` verifies `canonicalDigest` on the raw backup payload before mutation, with backward-compatible fallback only for legacy v1/non-canonical v2 dumps.
- **ID fidelity & conflict safety:** `restoreMongoBackup` matches target GridFS strictly by `fileId` first, failing deterministically before any DB mutation if `filename` collides under a different `_id` or if SHA-256/size/filename differs on the same `_id`. Only files uploaded during a failed restore attempt (`uploadedDuringRestore`) are deleted during rollback.
- **Bounded payload limits:** Export emits compact JSON (`JSON.stringify`), `/backup/status` reports `maxBackupUploadBytes: 52428800` and `exceedsRestoreUploadLimit` above `32 MB` raw attachments, `POST /backup/restore` enforces `50 MB` multipart (`5 MB` JSON body), and `SettingsPage.tsx` checks `backupFile.size` before upload.

---

## I. Orphan Cleanup Safety

- `inspectMongoOrphanGridFSFiles` collects references from `order_attachments`, `expenses`, **and** `expense_audit_logs` (`previous_json` & `new_json`), failing closed (`409`) if any historical audit snapshot cannot be parsed safely.
- Files uploaded within `DEFAULT_ORPHAN_MIN_AGE_MS` (`15` minutes) are classified as `protectedRecent` and never deleted to protect concurrent in-flight uploads.
- `POST /api/system/files/cleanup-orphans` defaults to `dryRun: true`, requires `dryRun: false` and `confirmation: 'CLEANUP_ORPHAN_GRIDFS_FILES'` to delete candidates, and writes an `ORPHAN_FILES_CLEANED` record in `activity_logs`.

---

## J. MongoDB Index Validation

- `GRIDFS_INDEX_PLANS` (`prisha_files.files`: `{ filename: 1, uploadDate: 1 }`; `prisha_files.chunks`: `{ files_id: 1, n: 1 }` unique) is shared by `initializeMongoGridFS` and `validateMongoDeployment`.
- `validateMongoDeployment` detects missing/conflicting GridFS indexes across equivalent key/unique definitions without dropping existing production indexes automatically, and `--apply-indexes` initializes both business and GridFS indexes safely.

---

## K. Dependency Security Audit

| Workspace | Count Summary (Current `npm audit --json`) | Key Remaining Advisories & Remediation Guidance |
|---|---|---|
| **Root (`.`)** | **0** total | Clean. |
| **Frontend (`frontend/`)** | **0** total | Clean (`169` prod, `150` dev, `82` optional). |
| **Backend (`backend/`)** | **7** total (`2 high`, `5 moderate`, `0 critical`) | All stem from direct prod dep `exceljs@4.4.0` (`unzipper <=0.12.3` high Zip Slip `GHSA-2756-j7rr-9464`, `archiver`, `archiver-utils`, `zip-stream`, `glob <=14.0.5`, `rimraf`). **Do not run `npm audit fix --force`** (suggests incompatible downgrade `exceljs@1.7.0`). Mitigate short-term because `orders.ts` loads `.xlsx` in memory without filesystem extraction via `unzipper.Extract`; schedule library migration off `exceljs` for full remediation. |
| **Desktop (`desktop/`)** | **24** total (`1 critical`, `12 high`, `11 moderate` — `devDependencies` / Electron toolchain only) | Driven by `electron@^33.2.0` (`<=42.11.15` high advisories) and `electron-builder@^25.1.8` (`tar <=8.0.1` critical, `app-builder-lib`, `builder-util-runtime`, `minimatch`). Fix requires major upgrades (`electron-builder@26.18.0`, Electron `42+`/`45+`). Because major Electron bumps affect Chromium/preload/packaging behavior, handle in a dedicated upgrade + Windows GUI regression pass rather than blindly forcing majors. |

---

## L. Automated Test Results

All test suites ran **after final edits**:

| Suite | Command | Outcome | Notes / Coverage |
|---|---|---|---|
| **Backend Typecheck** | `npm --prefix backend run typecheck` | **PASS** (exit `0`) | `tsc --noEmit` |
| **Frontend Typecheck** | `npm --prefix frontend run typecheck` | **PASS** (exit `0`) | `tsc -b` |
| **Backend Suite** | `npm --prefix backend test` | **41 PASS / 0 FAIL / 1 SKIP** (exit `0`) | Runs `mongodbInfrastructure`, `mongodbDomains`, `mongodbBatch2`, `mongodbMigration`, `mongodbRoutes`, `mongodbPhase6`, `mongodbPhase7` against **MockMongo**; real MongoDB `GridFSBucket` test skipped because `MONGODB_TEST_URI` is unset. |
| **Frontend Suite** | `npm --prefix frontend test` | **4 PASS / 0 FAIL** (exit `0`) | `node --test tests/frontendPhase7.test.ts` (mocked `fetch`/`Blob`/`window`). |
| **Desktop Suite** | `npm --prefix desktop test` | **5 PASS / 0 FAIL** (exit `0`) | `node --test desktop.test.js` (unit/mocked fetch). |

---

## M. Build and Packaging Results

- `npm --prefix backend run build` (`tsc`): **PASS** (exit `0`).
- `npm --prefix frontend run build` (`tsc -b && vite build`): **PASS** (`2045 modules transformed`, `dist/` built cleanly in `10.81s`, exit `0`).
- `npm --prefix desktop run pack` (`electron-builder --dir`): **PASS** (`desktop/dist-electron/win-unpacked/Prisha Production.exe` packaged via `electron@33.4.11` x64 `win32`, code signing skipped with no signing cert, exit `0`).
- *Note:* `npm --prefix desktop run build:win` (NSIS setup installer `.exe` generation + live Windows GUI smoke testing) was not executed.

---

## N. Remaining Risks and Limitations

1. **Real MongoDB + Native `GridFSBucket` Runtime Integration Unverified Locally:** All 41 passing backend tests use `MockMongo`; native `GridFSBucket` chunk streaming against a real replica set remains pending until `MONGODB_TEST_URI` is run against a non-production cluster.
2. **Logical Backup 50 MB Ceiling:** HTTP v2 JSON+Base64 backup/restore is capped at `50 MB` (`~32 MB` raw GridFS attachments). Larger datasets must rely on **MongoDB Atlas automated snapshots / PITR**.
3. **Unresolved Dependency Toolchain Advisories:** `backend/exceljs@4.4.0` (high `unzipper` advisory) and `desktop` `devDependencies` (`tar` critical / `electron` high / `electron-builder` high) remain pending controlled major migrations.
4. **Live Hosted Cutover Behavior:** Safari/Firefox/Chrome third-party cookie behavior, Render cold starts/worker billing tier (`render.yaml` has `autoDeployTrigger: off`), and live Windows Electron `.exe` interactive UX require hosted verification.

---

## O. Manual Steps Requiring User Action

1. **Provision & Validate Non-Production MongoDB Atlas Replica Set:**
   - Run `MONGODB_URI=<non-prod-uri> npm --prefix backend run mongodb:validate -- --apply-indexes --probe-write --probe-transactions`.
   - Run `MONGODB_TEST_URI=<non-prod-test-uri> npm --prefix backend test` to verify the skipped real `GridFSBucket` integration test passes.
2. **Configure Production Domain / Proxy Topology:**
   - **Option A (Recommended):** Map custom subdomains (`app.yourdomain.com` on Vercel, `api.yourdomain.com` on Render) and set Render API env vars: `COOKIE_DOMAIN=.yourdomain.com`, `COOKIE_SAME_SITE=lax`, `CORS_ORIGIN=https://app.yourdomain.com`.
   - **Option B (`.vercel.app` Proxy):** Add `/api/(.*)` rewrite in `frontend/vercel.json` targeting your Render API URL, leave `VITE_API_BASE_URL` blank on Vercel, and set `COOKIE_SAME_SITE=lax` on Render.
3. **Set Required Render & Vercel Secrets:** Populate `MONGODB_URI`, `SESSION_SECRET`, `COOKIE_SECRET`, optional `SMTP_*` / `FCM_*`, and `VITE_API_BASE_URL` (if split-origin) in provider dashboards; enable a paid Render worker instance for `prisha-production-worker`.
4. **Windows Electron Verification:** Build NSIS/portable installers via `npm --prefix desktop run build:win` on a clean Windows environment, launch `connect.html`, sign in, verify session persistence across restarts, and confirm downloads/reports work end-to-end.
5. **Plan Controlled Dependency Upgrades:** Schedule replacing `exceljs@4.4.0` (`backend`) and upgrading `electron` / `electron-builder` (`desktop`) in a dedicated future milestone with full Windows installer regression testing.

---

## P. Final Production Readiness Verdict

**CONDITIONALLY READY — Local remediation complete; manual verification remains.**
