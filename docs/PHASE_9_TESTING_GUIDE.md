# Prisha Production — Phase 9 Integration Testing Guide

## 1. Purpose & Protection Principle

The existing `MONGODB_URI` database (`prisha_production`) contains real business records and **must never** be targeted by write-enabled automated tests, demo seeds, transaction probes, or backup restores.

Phase 9 enforces fail-closed isolation via `backend/src/db/mongo/testIsolation.ts` (`resolveIsolatedTestEnvironment` and `assertSafeTestDatabaseOwnership`).

---

## 2. Dedicated Atlas Test Database Configuration

To execute the live end-to-end MongoDB Atlas integration suite (`npm --prefix backend run test:integration`), configure an isolated test database before running tests:

### Recommended Explicit Database-Scoped Setup (Atlas Cluster)
MongoDB built-in roles do **not** support wildcard database names (like `prisha_production_test_*`)—they require explicit database names. Grant the test user scoped permissions on **both** fixed databases below:

- **Source Test Database:** `prisha_production_test_main`
- **Restore Test Database:** `prisha_production_test_restore`
- **Database Name Mode:** Static/explicit by default (`MONGODB_TEST_DYNAMIC_NAMES` defaults to `false`). Both the Phase 7 live GridFS test (`mongodbPhase7.test.ts`) and Phase 9 integration suite (`mongodbIntegration.test.ts`) reuse the **same** restricted test user.

1. In **MongoDB Atlas → Database Access**, create a dedicated database user (for example `prisha_test_runner`) with **Specific Privileges → Built-in Roles**:
   - `readWrite` on database `prisha_production_test_main`
   - `dbAdmin` on database `prisha_production_test_main` *(optional but recommended for clean `dropDatabase()` & index probes; if omitted, cleanup automatically falls back to dropping collections using `readWrite`)*
   - `readWrite` on database `prisha_production_test_restore`
   - `dbAdmin` on database `prisha_production_test_restore` *(optional)*
   - **Never** grant any role on `prisha_production`, `admin`, `local`, or cluster-wide `*`.
2. Set the following environment variables in your PowerShell session (or local shell; never paste secrets into chat or commit them):

```powershell
# PowerShell example (placeholder credentials only)
$env:MONGODB_TEST_URI = "mongodb+srv://<test_user>:<url_encoded_password>@<your-cluster>.mongodb.net/prisha_production_test_main?retryWrites=true&w=majority"
$env:MONGODB_TEST_DB_NAME = "prisha_production_test_main"
$env:MONGODB_TEST_RESTORE_DB_NAME = "prisha_production_test_restore"
```

*(Optional)* If running on Windows with loopback-only Node c-ares DNS, `backend/src/db/mongo/dnsSupport.ts` handles SRV resolution automatically, or you can set `$env:MONGODB_DNS_SERVERS = "1.1.1.1,8.8.8.8"`.

---

## 3. Fail-Closed Isolation Safeguards

`resolveIsolatedTestEnvironment()` enforces all of the following before opening a write-enabled connection:
1. **`MONGODB_TEST_URI` must be explicitly non-empty** — never falls back to `MONGODB_URI`.
2. **Valid scheme check** — must use `mongodb://` or `mongodb+srv://`.
3. **Production URI guard** — rejects matching `MONGODB_URI` unless an explicit isolated `MONGODB_TEST_DB_NAME` override is provided.
4. **Approved naming prefix** — test database name and disaster-recovery restore database name must both start with `prisha_production_test_`.
5. **Protected database blocklist** — refuses `admin`, `local`, `config`, `prisha_production`, and any DB name discovered in `MONGODB_DB_NAME` / `MONGODB_URI` / `.env`.
6. **Test-owned drop guard** — `assertSafeTestDatabaseOwnership()` blocks `dropDatabase()` on any database not created and tracked by the active test run.
7. **Automated test `.env` isolation** — `backend/src/config/loadEnv.ts` skips loading root/backend `.env` into `process.env` when running under `NODE_TEST_CONTEXT` or `NODE_ENV=test`.

---

## 4. Test Execution Commands

### Mocked & Security Regression Suites (No Atlas Write Access Needed)
```powershell
npm run typecheck
npm --prefix backend test
npm --prefix frontend test
npm --prefix desktop test
npm run build
```

### Live Isolated MongoDB Atlas Integration Suite
*(Run only after setting `$env:MONGODB_TEST_URI` / `$env:MONGODB_TEST_DB_NAME`)*
```powershell
npm --prefix backend run test:integration
```

### Read-Only Atlas Health & Schema Inspection
*(Does not modify data or create indexes)*
```powershell
npm --prefix backend run mongodb:validate
```

### Staging / Non-Production Cutover Validation (Explicit Write/Index/Tx Probes)
*(Run **only** when `MONGODB_URI` points to a staging database explicitly approved for schema initialization)*
```powershell
npm --prefix backend run mongodb:validate -- --apply-indexes --probe-write --probe-transactions
```

---

## 5. Fixtures, Scenarios & Cleanup

- All automated suites generate **100% synthetic fixtures** in memory (unit/mocked) or inside `isolated.databaseName` and `isolated.restoreDatabaseName` (live integration).
- **Backup & Restore Disaster Recovery Simulation:** `backend/tests/mongodbIntegration.test.ts` populates `isolated.databaseName` with synthetic orders, karigars, GridFS binaries, expenses, and payments, exports Backup v2 (`canonical-sha256-v1`), initializes test admin auth in `isolated.restoreDatabaseName`, restores collections + GridFS payloads, and verifies exact document counts and SHA-256 file hashes.
- **Cleanup (`finally`):** Stops any test worker instance, closes `mongoConnection` and `MongoClient`, verifies ownership via `assertSafeTestDatabaseOwnership()`, and drops only `ownedDatabaseNames`.

---

## 6. Troubleshooting

| Symptom | Cause | Resolution |
|---|---|---|
| `test:integration` prints `# SKIP: MONGODB_TEST_URI is not configured` | Safety gate prevented touching `MONGODB_URI`. | Set `$env:MONGODB_TEST_URI` to an isolated test cluster or `prisha_production_test_*` DB. |
| `MongoConfigurationError: Integration test database name must start with prisha_production_test_` | Configured test DB lacks required prefix. | Rename DB or set `MONGODB_TEST_DB_NAME=prisha_production_test_<name>`. |
| `querySrv ECONNREFUSED` on Windows | Node c-ares defaulted to `127.0.0.1`. | Ensure `ensureSrvDnsServers()` runs before connect or set `MONGODB_DNS_SERVERS=1.1.1.1,8.8.8.8`. |
| Restore error `Target ... references an admin that is not present` | Target DB lacks the matching `_id` in `admins`. | Seed/restore admin identity first before calling `restoreMongoBackup()`. |
