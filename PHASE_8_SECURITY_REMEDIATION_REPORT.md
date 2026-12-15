# PHASE 8 — DEPENDENCY SECURITY REMEDIATION AND REGRESSION VALIDATION REPORT

**Project:** Prisha Production (`E:\Prisha Production`)  
**Date:** 2026-12-14 (IST)  
**Environment:** Node.js `v24.15.0`, npm `11.12.1`, Windows x64 (`10.0.19045`)

---

## A. Executive Summary

Phase 8 eliminated all backend spreadsheet runtime vulnerabilities, upgraded the Electron runtime and Electron Builder packaging toolchain cleanly, hardened `.xlsx` and `.csv` parsing/export against archive and XML attacks, added comprehensive Phase 8 regression suites, and verified all production builds and Windows installers (`win-unpacked`, NSIS setup `.exe`, and Portable `.exe`).

- **Backend vulnerabilities reduced from `7` (`2 high`, `5 moderate`) to `0` (`0` full, `0` prod-only):** Replaced unmaintained `exceljs@4.4.0` with a centralized, hardened `spreadsheetService.ts` adapter backed by `read-excel-file@9.3.27` and `fflate@0.8.4`. Fixed an incidental `POST /api/orders/import/commit` schema bug (`advancePaymentRef: null` previously rejected by Zod), added HTTP `400` status mapping on `Multer` extension/MIME rejections, added strict ZIP-bomb/traversal/XXE/macro/external-link guards, and fixed a trailing-row CSV limit bypass caught by regression tests.
- **Desktop runtime vulnerabilities reduced from `24` (`1 critical`, `12 high`, `11 moderate`) to `12` (`0 critical`, `1 high`, `11 moderate`) full / `0` prod-only:** Upgraded `electron` `33.4.11` -> `45.7.0` (eliminating all 47 Electron runtime advisories and both `extract-zip` highs) and `electron-builder` `25.1.8` -> `26.18.1` (eliminating the `tar` critical advisory and high advisories across `builder-util-runtime`, `@electron/rebuild`, `app-builder-lib`, `cacache`, `dmg-builder`, and `node-gyp`). Remaining advisories exist solely in packaging `devDependencies` (`app-builder-lib` pinning `tar@^7.5.7`), with zero `devDependencies` bundled in packaged `app.asar`.
- **Root and Frontend remain clean (`0` vulnerabilities full and prod-only).**
- **All local checks pass after final code edits:** Backend `tsc --noEmit`, Frontend `tsc -b`, Backend tests (`44 passed, 0 failed, 1 env-gated skipped`), Frontend tests (`4 passed`), Desktop tests (`7 passed`), production builds (`tsc`, `vite build`), `npm ci --dry-run` lockfile checks, Electron unpacked packaging, NSIS `.exe` installer, and Portable `.exe` packaging.

---

## B. Initial Dependency Audit (Stage A Baseline)

Ran `npm audit --json` and `npm audit --omit=dev --json` across all four package scopes prior to Phase 8 changes:

| Package Scope | Full Audit Total | Critical | High | Moderate | Low | Production-Only (`--omit=dev`) Total |
|---|---:|---:|---:|---:|---:|---:|
| **Root (`.`)** | 0 | 0 | 0 | 0 | 0 | 0 |
| **Frontend (`frontend/`)** | 0 | 0 | 0 | 0 | 0 | 0 |
| **Backend (`backend/`)** | **7** | 0 | **2** | **5** | 0 | **7** |
| **Desktop (`desktop/`)** | **24** | **1** | **12** | **11** | 0 | **0** |

---

## C. Vulnerability-by-Vulnerability Analysis

### 1. Backend Initial Advisories (`7` total — all via `exceljs@4.4.0`)

| Package | Severity | Direct? | Advisory / Chain | Vulnerable Range | Actual Exposure & Compatibility | Phase 8 Action |
|---|---|---|---|---|---|---|
| `exceljs` | High | Yes | Depends on vulnerable `archiver` & `unzipper` | `>=0.3.1` | Latest upstream is `4.4.0` (`4.4.1-prerelease.0` unpatched); `npm audit` suggests `1.7.0` (incompatible major downgrade). Runtime `.xlsx` parsing and export active in `routes/orders.ts` & `routes/reports.ts`. | **Replaced** with `read-excel-file@^9.3.27` + `fflate@^0.8.4` in centralized `spreadsheetService.ts`. |
| `unzipper` | High | No | `GHSA-2756-j7rr-9464` (Zip Slip arbitrary file write) via `exceljs` | `<=0.12.4` | Loaded indirectly by `exceljs` during workbook import. | **Eliminated** by removing `exceljs`. |
| `archiver`, `archiver-utils`, `zip-stream` | Moderate | No | `exceljs -> archiver -> archiver-utils -> glob` | `0.20.0–7.0.1` / `>=0.2.0` / `0.8.0–6.0.1` | Loaded by `exceljs` `.xlsx` writer. | **Eliminated** by removing `exceljs`. |
| `glob`, `rimraf` | Moderate | No | `GHSA-c6wh-w8c3-cv3g` (`glob <=14.0.5`) via `archiver-utils` | `<=14.0.5` / `2.3.0–6.1.3` | Transitive archive dependency under `exceljs`. | **Eliminated** by removing `exceljs`. |

### 2. Desktop Initial Advisories (`24` total — `devDependencies` / Electron toolchain only)

| Package | Severity | Direct? | Advisory IDs / Chain | Vulnerable Range | Exposure Scope | Phase 8 Action |
|---|---|---|---|---|---|---|
| `tar` | **Critical** (+ High) | No | Multiple `node-tar` advisories incl. `GHSA-23hp-3jrh-7fpw` (Critical DoS), `GHSA-34x7-hfp2-rc4v`, `GHSA-8qq5-rm4j-mr97`, `GHSA-mhqm-9wj8-w7r4`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-7c32-79xj-j3jp`, etc. via `electron-builder -> app-builder-lib -> cacache / node-gyp / @electron/rebuild / tar` | `<=8.0.1` | Build/packaging time only (`devDependencies`). | Critical eliminated (`electron-builder@26.18.1` brings `tar@7.5.24`); **1 High (`<8.0.0`/`<8.0.2`) remains** because stable `app-builder-lib@26.18.1` requires `tar@^7.5.7` (`tar@8.x` is a breaking major used only in unreleased `27.0.0-alpha.17`). |
| `electron` | High | Yes | 47 runtime advisories incl. `GHSA-vmqv-hx8q-j7mg`, `GHSA-8337-3p73-46f4`, `GHSA-h7rp-cf8h-j98x`, `GHSA-9f4c-93c8-jc8g`, `GHSA-hq2x-r82h-9wj4`, `GHSA-jr5w-w6x2-84p9`, etc. | `<=42.11.15 \|\| 43.0.0-alpha.1–beta.8` | Desktop Chromium / Node runtime. | **Resolved** by upgrading `electron` `33.4.11` -> `45.7.0`. |
| `extract-zip` | High | No | `GHSA-jmr9-qjv8-65gv`, `GHSA-7pqw-9j4j-h8q3` via `electron -> @electron/get -> extract-zip` | `<=2.0.1` | Install/build download tooling. | **Resolved** (`electron@45.7.0` uses `@electron-internal/extract-zip@^1.0.1`). |
| `builder-util-runtime`, `builder-util` | High | No | `GHSA-p2f4-r6v6-j797` via `electron-builder` | `<9.7.0` | Build/updater metadata tooling. | **Resolved** (`electron-builder@26.18.1` uses `builder-util-runtime@9.7.1`). |
| `app-builder-lib`, `dmg-builder`, `electron-builder`, `@electron/rebuild`, `cacache`, `node-gyp` | High | Partial | `GHSA-7g7r-gx96-252g` (`<26.15.0`) + `tar` / `glob` / `minimatch` chains | See audit output | Packaging toolchain only. | High `GHSA-7g7r-gx96-252g` & `cacache`/`@electron/rebuild`/`node-gyp`/`dmg-builder` highs **resolved** in `electron-builder@26.18.1`; remaining moderate advisories stem from transitive `glob@7.2.3` (`GHSA-c6wh-w8c3-cv3g`) and `minimatch@10.2.6` (`GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`). |

---

## D. Backend Spreadsheet Remediation & Upload Security Hardening (Stages B & C)

Created centralized adapter [spreadsheetService.ts](file:///E:/Prisha%20Production/backend/src/services/spreadsheetService.ts) using `read-excel-file/universal@9.3.27` and `fflate@0.8.4` (`0` audit advisories), updating [orders.ts](file:///E:/Prisha%20Production/backend/src/routes/orders.ts), [reports.ts](file:///E:/Prisha%20Production/backend/src/routes/reports.ts), [upload.ts](file:///E:/Prisha%20Production/backend/src/middleware/upload.ts), and [domains/orders.ts](file:///E:/Prisha%20Production/backend/src/db/mongo/domains/orders.ts):

- **Preserved contracts:** All 13 order import columns/widths/worksheet (`Orders Import`) + sample rows (`Kiran Desai`, `Shreeji Banquets`), all 20 report XLSX/CSV exports (`Prisha Production — <Title>`, period strip, summary row), integer-paise parsing (`rupeesToPaise`), and duplicate order checks remain intact.
- **Layered upload & pre-parse defenses (`SPREADSHEET_LIMITS`):**
  - `uploadSpreadsheetMemory` `fileFilter` strictly permits `.xlsx` / `.csv` + matching MIME types, tagging rejections with `statusCode: 400` (fixing prior generic `Error` -> `500` mapping in `errorHandler.ts`).
  - Magic signature inspection rejects executables (`MZ`, `ELF`), `#!` scripts, HTML/SVG/PHP payloads, legacy `.xls` BIFF binaries, NUL bytes, and invalid UTF-8 sequences.
  - Streaming ZIP inspection (`inspectXlsxArchiveSecurity` via `fflate.Unzip` pushing `32 KB` slices) validates entries **before** full parse: rejects path traversal (`..`, `\`, leading `/`, drive letters, duplicate entry names), `> 250` archive entries, `> 15 MB` per entry, `> 30 MB` total decompressed bytes, `> 100:1` ZIP-bomb compression ratios, macros (`vbaProject.bin`, `.bin`/`.exe`/`.js`/`.vbs`), external links (`xl/externalLinks/`, `TargetMode="External"`), XML DTD/XXE (`<!DOCTYPE`, `<!ENTITY`), and missing OOXML parts (`[Content_Types].xml`, `xl/workbook.xml`, `xl/worksheets/sheet*.xml`).
  - Post-ZIP caps enforce `<= 20` worksheets, `<= 5000` data rows (`parseCsvLines` unified row commit check prevents trailing-row bypass), `<= 100` columns, `<= 2000`-char cells, finite numbers, valid calendar `YYYY-MM-DD` dates, and non-executable string cells (`t="inlineStr"`) in exports plus CSV formula-injection neutralization (`'=` / `'+'` / `'-'` / `'@'`).
  - Fixed `orderInputSchema` in [domains/orders.ts](file:///E:/Prisha%20Production/backend/src/db/mongo/domains/orders.ts) (`advancePaymentRef` `.nullable()`) so `POST /api/orders/import/commit` commits valid rows cleanly inside per-row transactions while invalid rows leave zero partial customer/order records.

---

## E. Electron Runtime Upgrade (Stage D)

- Upgraded `electron` from `^33.2.0` (`33.4.11`) to **`^45.7.0`** (`45.7.0`, running on Node `24.15.0` / Chromium compatible with Windows x64).
- Eliminated all 47 Electron advisories (`<=42.11.15`) and high `extract-zip` advisories.
- Extracted token persistence into [tokenStore.js](file:///E:/Prisha%20Production/desktop/tokenStore.js) (included in `desktop/package.json` `build.files`), preserving all Phase 7 controls in [main.js](file:///E:/Prisha%20Production/desktop/main.js), [preload.js](file:///E:/Prisha%20Production/desktop/preload.js), and [config.js](file:///E:/Prisha%20Production/desktop/config.js): `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `allowRunningInsecureContent: false`, write-only preload IPC (`getConfigSync`/`getConfig`/`setServerUrl`/`testServer`/`setAuthToken`/`clearAuthToken`), `safeStorage` encryption, `webRequest` origin-scoped Bearer injection, logout/401/server-change token clearing, `will-navigate` restriction, and `will-download` allowlisting.

---

## F. Electron Builder Remediation (Stage E)

- Upgraded `electron-builder` from `^25.1.8` (`25.1.8`) to **`^26.18.1`** (`26.18.1`).
- Eliminated the critical `tar` advisory, `builder-util-runtime` high (`GHSA-p2f4-r6v6-j797`), `app-builder-lib` AppImage high (`GHSA-7g7r-gx96-252g`), and `dmg-builder`/`@electron/rebuild`/`cacache`/`node-gyp` high chains.
- Preserved app metadata (`com.prishaproduction.app`, `Prisha Production`, `assets/icon.png`, Windows x64 `nsis` + `portable`, `deleteAppDataOnUninstall: false`).
- Inspected packaged `desktop/dist-electron/win-unpacked/resources/app.asar` with `@electron/asar`: contains **only** `assets/icon.png`, `config.js`, `connect.html`, `main.js`, `package.json`, `preload.js`, and `tokenStore.js` — zero `devDependencies` bundled.

---

## G. Dependency Version Changes

| Package Scope | Package Name | Previous Version | New Version | Reason for Change | Compatibility Assessment |
|---|---|---:|---:|---|---|
| `backend/` (`dependencies`) | `exceljs` | `^4.4.0` (`4.4.0`) | **Removed** | 7 advisories (2 high `unzipper` Zip Slip, 5 moderate `archiver`/`glob`); no patched upstream `4.x` release. | Replaced by centralized `spreadsheetService.ts`; API contracts preserved. |
| `backend/` (`dependencies`) | `read-excel-file` | — | `^9.3.27` (`9.3.27`) | Secure zero-advisory `.xlsx` reader (`fflate` + `saxen`). | Full CJS (`read-excel-file/universal`) + TypeScript types verified against multi-sheet, date, Unicode, and formula workbooks. |
| `backend/` (`dependencies`) | `fflate` | — | `^0.8.4` (`0.8.4`) | Dependency-free ZIP streaming validator & OOXML `.xlsx` writer (`0` advisories). | Full CJS & Node `Buffer` compatibility verified by HTTP template/report round-trip tests. |
| `desktop/` (`devDependencies`) | `electron` | `^33.2.0` (`33.4.11`) | `^45.7.0` (`45.7.0`) | Fixes 47 Electron advisories (`<=42.11.15`) + `extract-zip` highs. | Verified against all `BrowserWindow`, `session`, `safeStorage`, `webRequest`, and preload APIs + unpacked/NSIS/portable builds (`Node >=22.12`). |
| `desktop/` (`devDependencies`) | `electron-builder` | `^25.1.8` (`25.1.8`) | `^26.18.1` (`26.18.1`) | Eliminates critical `tar` & `builder-util-runtime` / `app-builder-lib` highs. | Verified Windows x64 `win-unpacked`, `NSIS`, and `Portable` builds. |

---

## H. Files Created

- [backend/src/services/spreadsheetService.ts](file:///E:/Prisha%20Production/backend/src/services/spreadsheetService.ts) — Centralized secure `.xlsx`/`.csv` parser, ZIP-bomb/XXE/traversal/macro inspector, OOXML writer, and CSV formula-injection escaper.
- [backend/tests/mongodbPhase8.test.ts](file:///E:/Prisha%20Production/backend/tests/mongodbPhase8.test.ts) — Phase 8 spreadsheet feature, security attack rejection, HTTP import round-trip, atomic rollback, and report export regression tests.
- [desktop/tokenStore.js](file:///E:/Prisha%20Production/desktop/tokenStore.js) — Testable `safeStorage`-backed encrypted desktop session token store.
- [PHASE_8_SECURITY_REMEDIATION_REPORT.md](file:///E:/Prisha%20Production/PHASE_8_SECURITY_REMEDIATION_REPORT.md) — This completion report.

---

## I. Files Modified

- [backend/package.json](file:///E:/Prisha%20Production/backend/package.json) & [backend/package-lock.json](file:///E:/Prisha%20Production/backend/package-lock.json) — Replaced `exceljs` with `read-excel-file@^9.3.27` & `fflate@^0.8.4`; added `tests/mongodbPhase8.test.ts` to `test:mongodb`.
- [backend/src/middleware/upload.ts](file:///E:/Prisha%20Production/backend/src/middleware/upload.ts) — Added extension/MIME `fileFilter` on `uploadSpreadsheetMemory` and `statusCode: 400` on upload filter rejections.
- [backend/src/routes/orders.ts](file:///E:/Prisha%20Production/backend/src/routes/orders.ts) — Switched template/import to `spreadsheetService.ts`, enforced row cap (`<= 5000`), and validated real calendar `YYYY-MM-DD` dates.
- [backend/src/db/mongo/domains/orders.ts](file:///E:/Prisha%20Production/backend/src/db/mongo/domains/orders.ts) — Allowed `advancePaymentRef` to be nullable in `orderInputSchema` so order imports succeed.
- [backend/src/routes/reports.ts](file:///E:/Prisha%20Production/backend/src/routes/reports.ts) — Switched Excel & CSV report exports to `buildXlsxBuffer` / `buildCsvDocument`.
- [desktop/package.json](file:///E:/Prisha%20Production/desktop/package.json) & [desktop/package-lock.json](file:///E:/Prisha%20Production/desktop/package-lock.json) — Upgraded `electron@^45.7.0` and `electron-builder@^26.18.1`; added `tokenStore.js` to `build.files`.
- [desktop/main.js](file:///E:/Prisha%20Production/desktop/main.js) — Wired `tokenStore.js` into main process cleanly.
- [desktop/desktop.test.js](file:///E:/Prisha%20Production/desktop/desktop.test.js) — Added mocked `electron` preload IPC verification and `tokenStore` `safeStorage` encryption/clearing tests.
- [docs/PRODUCTION_DEPLOYMENT.md](file:///E:/Prisha%20Production/docs/PRODUCTION_DEPLOYMENT.md) — Documented `spreadsheetService.ts` validation limits and dependencies.

---

## J. Regression Test Results (Executed After Final Edits)

| Suite | Command | Passed | Failed | Skipped | Exit Code | Environment Note |
|---|---|---:|---:|---:|---:|---|
| **Backend Typecheck** | `npm --prefix backend run typecheck` | PASS | 0 | 0 | `0` | `tsc --noEmit` |
| **Frontend Typecheck** | `npm --prefix frontend run typecheck` | PASS | 0 | 0 | `0` | `tsc -b` (ran prior to doc/report edits; zero frontend code changed after) |
| **Backend Tests** | `npm --prefix backend test` | **44** | **0** | **1** | `0` | Covers Phases 1–8 (`mongodbInfrastructure`, `Domains`, `Batch2`, `Migration`, `Routes`, `Phase6`, `Phase7`, `Phase8`) using `MockMongo`; real MongoDB integration test skipped because `MONGODB_TEST_URI` is unset. |
| **Frontend Tests** | `npm --prefix frontend test` | **4** | **0** | 0 | `0` | `node --test tests/frontendPhase7.test.ts` (mocked `fetch`/`Blob`/`window`). |
| **Desktop Tests** | `npm --prefix desktop test` | **7** | **0** | 0 | `0` | `node --test desktop.test.js` (config, preload IPC, `tokenStore` `safeStorage`, origin/download/navigation allowlists). |
| **Lockfile Consistency** | `npm ci --dry-run` (all 4 scopes) | PASS | 0 | 0 | `0` | Root, Backend, Frontend, Desktop lockfiles validated cleanly. |

---

## K. Build and Packaging Results

| Target | Command | Result | Verified Artifacts / Details |
|---|---|---|---|
| **Backend Build** | `npm --prefix backend run build` | **PASS** (exit `0`) | `tsc` compiled cleanly to `backend/dist/`. |
| **Frontend Build** | `npm --prefix frontend run build` | **PASS** (exit `0`) | `vite build` (`2045` modules) emitted `frontend/dist/`. |
| **Desktop Unpacked (`win32` x64)** | `npm --prefix desktop run pack` | **PASS** (exit `0`) | Packaged `electron@45.7.0` -> `desktop/dist-electron/win-unpacked/Prisha Production.exe`; inspected `resources/app.asar` (strictly 7 runtime files + icon, zero `devDependencies`). |
| **Desktop Windows Installers (NSIS + Portable)** | `npm --prefix desktop run build:win` | **PASS** (exit `0`) | Generated unsigned x64 binaries under `desktop/dist-electron/`: `Prisha Production-Setup-1.0.0.exe` (`121,403,543` bytes), `Prisha Production-Setup-1.0.0.exe.blockmap` (`127,527` bytes), and `Prisha Production-Portable-1.0.0.exe` (`110,475,702` bytes). *Code signing skipped (no signing certificate configured); GUI installer launch not manually executed.* |

---

## L. Final Dependency Audit (Before vs. After)

| Package Scope | Audit Mode | Baseline (Stage A) | Final (Stage J) | Delta |
|---|---|---:|---:|---|
| **Root (`.`)** | Full | `0` | **`0`** | Clean (`0`) |
| **Root (`.`)** | Prod-Only (`--omit=dev`) | `0` | **`0`** | Clean (`0`) |
| **Frontend (`frontend/`)** | Full | `0` | **`0`** | Clean (`0`) |
| **Frontend (`frontend/`)** | Prod-Only (`--omit=dev`) | `0` | **`0`** | Clean (`0`) |
| **Backend (`backend/`)** | Full | `7` (`2 high`, `5 mod`) | **`0`** | **-7 (100% remediated)** |
| **Backend (`backend/`)** | Prod-Only (`--omit=dev`) | `7` (`2 high`, `5 mod`) | **`0`** | **-7 (100% remediated)** |
| **Desktop (`desktop/`)** | Full (`devDependencies`) | `24` (`1 crit`, `12 high`, `11 mod`) | **`12`** (`0 crit`, `1 high`, `11 mod`) | **-12 (-1 critical, -11 high)** |
| **Desktop (`desktop/`)** | Prod-Only (`--omit=dev`) | `0` | **`0`** | Clean (`0` runtime shipped deps) |

---

## M. Remaining Security Risks

1. **Desktop `devDependencies` Build Toolchain Advisories (`1 high`, `11 moderate`):**
   - `tar@7.5.24` (**High**, `<8.0.2` via `electron-builder -> app-builder-lib -> tar@^7.5.7`), plus transitive `glob@7.2.3` and `minimatch@10.2.6` (**Moderate**, affecting `@electron/asar`, `@electron/universal`, `rimraf`, `temp`, `electron-winstaller`).
   - **Why unresolved:** `tar@8.x` and `minimatch@11.x` are breaking majors not supported by stable `electron-builder@26.18.1` (upstream migration is only in unreleased `27.0.0-alpha.17`).
   - **Exposure & Controls:** Strictly `devDependencies` invoked during packaging on trusted developer CI/workstations; verified excluded from `resources/app.asar` and `Prisha Production.exe`. Does **not** expose end-users at runtime, though developers/CI should only package trusted local sources until `electron-builder` v27 GA lands.
2. **Unsigned Windows Installers:** `Prisha Production-Setup-1.0.0.exe` and `Prisha Production-Portable-1.0.0.exe` are unsigned and will prompt Windows SmartScreen unless signed later by an owner-provided EV/OV Authenticode certificate.
3. **Environment-Gated Real MongoDB Integration Test Skipped Locally:** All 44 passing backend tests run against `MockMongo`; live `mongod`/Atlas replica-set transactions and native `GridFSBucket` streams await Phase 9 isolated DB testing.

---

## N. Preserved Phase 7 Controls

Verified continuously by [mongodbPhase7.test.ts](file:///E:/Prisha%20Production/backend/tests/mongodbPhase7.test.ts), [frontendPhase7.test.ts](file:///E:/Prisha%20Production/frontend/tests/frontendPhase7.test.ts), and [desktop.test.js](file:///E:/Prisha%20Production/desktop/desktop.test.js):

- Environment-aware cookie flags (`COOKIE_DOMAIN`, `COOKIE_SAME_SITE`, HTTPS `Secure`, `HttpOnly`, conditional `Partitioned`) — **PASS**.
- Explicit HTTPS `CORS_ORIGIN` allowlist enforcement and `csrfOriginGuard` (`Sec-Fetch-Site` / `Origin` checks on cookie mutations) — **PASS**.
- Authenticated `Blob` `downloadFile()` flows across Reports, Settings backups, Order import template, Order attachments, and Expense receipts — **PASS**.
- Electron `safeStorage` Bearer authentication, preload IPC isolation (no renderer tokens), logout/401/server-change clearing, navigation/download restrictions — **PASS**.
- Expense receipt injection rejection (`400`), upload rollback on failed update, `removeReceipt` support, and multipart order unlinking preservation — **PASS**.
- Canonical sorted-key SHA-256 backup digests, strict `fileId` + `filename` restore conflict checks, rollback isolation, and 50 MB / 32 MB bounds — **PASS**.
- Audit-aware fail-closed GridFS orphan cleanup with 15-minute grace window and non-destructive `dryRun: true` default — **PASS**.
- `GRIDFS_INDEX_PLANS` integrated into `validateMongoDeployment` — **PASS**.

---

## O. Manual Verification Requirements

1. **Phase 9 Isolated MongoDB Validation:** Point `MONGODB_TEST_URI` to an isolated non-production MongoDB replica set and run `npm --prefix backend test`, plus `MONGODB_URI=<non-prod-uri> npm --prefix backend run mongodb:validate -- --apply-indexes --probe-write --probe-transactions`.
2. **Interactive Windows GUI Smoke Test:** Install `desktop/dist-electron/Prisha Production-Setup-1.0.0.exe` (or run `Prisha Production-Portable-1.0.0.exe`) on Windows, verify `connect.html` -> live app login, restart session persistence, report/receipt downloads, and Server URL switching.
3. **Hosted Cutover Verification (Deferred):** Configure custom domain / Vercel `/api/*` rewrite, Render secrets, SMTP, and FCM on target non-production/staging environments before production launch.

---

## P. Phase 9 Readiness

- **Ready for Phase 9 (Isolated MongoDB Integration Validation):** Backend (`0` vulnerabilities), Frontend (`0` vulnerabilities), Desktop runtime (`electron@45.7.0`, `0` prod vulnerabilities), hardened spreadsheet processing, builds, and regression test suites are complete and stable locally.

---

## Q. Final Verdict

**PHASE 8 CONDITIONALLY COMPLETE — MANUAL VERIFICATION REQUIRED.**  
*(Local code, dependency upgrades, backend/frontend `0`-vulnerability production posture, regression tests, and Windows NSIS/portable builds are complete; real Atlas/GridFS integration validation, Windows GUI execution, and an eventual stable `electron-builder` v27 release to clear the final `1` `devDependency` build-time `tar` high advisory remain manual/pending.)*
