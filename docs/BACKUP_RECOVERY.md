# MongoDB Backup and Recovery

## Logical + GridFS Backup Format (`backupVersion: 2`)

The protected `GET /api/system/backup/json` endpoint produces a versioned (`backupVersion: 2`, `checksumAlgorithm: canonical-sha256-v1`), SHA-256 checksummed logical backup using recursive sorted-key canonical JSON serialization containing:

1. **Business collections (`tables`):** All 25 business collections (`code_counters`, `business_settings`, `customers`, `orders`, `order_items`, `order_status_history`, `order_attachments`, `karigars`, `karigar_assignments`, `work_tasks`, `attendance`, `materials`, `material_movements`, `equipment_categories`, `equipment`, `equipment_movements`, `expenses`, `expense_audit_logs`, `customer_payments`, `karigar_payments`, `calendar_events`, `notifications`, `scheduled_reminders`, `activity_logs`, `schema_migrations`).
2. **GridFS binary contents (`files` & `fileManifest`):** All stored binaries and metadata from the `prisha_files` GridFS bucket, including file `id`, `filename`, `contentType`, `length`, `uploadDate`, `metadata`, SHA-256 checksum, and Base64 payload.
3. **Excluded security collections:** Administrator credentials, sessions, device tokens, and notification outbox state (`admins`, `admin_sessions`, `fcm_device_tokens`, `notification_outbox`) are deliberately excluded.
4. **Metadata:** `appVersion`, `checksumAlgorithm`, sanitized `databaseName` (no URI/credentials), `createdAt`, `timezone: Asia/Kolkata`, and `integritySha256`.

`GET /api/system/backup/status` reports collection counts, GridFS bucket totals, and restore size caps (`maxBackupUploadBytes: 52428800`) without exposing credentials. The legacy `/api/system/backup/db` endpoint returns `410 Gone`.

## Validation and Restore (`POST /api/system/backup/restore`)

Restore accepts a `multipart/form-data` `.json` upload (`backupFile`, up to **50 MB**) or a small JSON body (`backup`, up to **5 MB** `express.json` limit).

- **Dry-run by default (`dryRun !== false`):** Validates backup version (`v2` canonical or legacy `v1`/`v2`), canonical SHA-256 integrity checksum, collection manifest, string `_id`s, `business_settings` singleton, admin references, per-file SHA-256 checksums, missing referenced binaries, and strict GridFS `_id` + `filename` conflict checks without mutating the database.
- **Confirmed execution:** Requires `dryRun: false` and explicit confirmation string `RESTORE_MONGODB_BACKUP`.
- **Safe file restore & rollback:** Identical existing GridFS files matching `id`, `filename`, `length`, and `sha256` are skipped cleanly. Filename collisions under a different `_id` fail validation safely rather than dangling references. Newly uploaded GridFS files are tracked; if the MongoDB collection transaction fails, only files uploaded during that failed restore attempt are rolled back.
- **UI access:** Settings -> MongoDB + GridFS Backups provides authenticated Blob export download, client-side size validation, `.json` upload dry-run validation, and explicit confirmation restore (admin-only).

## Remaining Limitations & Provider Backups

- **Upload restore cap (50 MB JSON / ~32 MB raw attachments):** Because v2 backups inline GridFS binaries as Base64 inside compact JSON and `POST /api/system/backup/restore` enforces a bounded 50 MB memory cap (`MAX_BACKUP_UPLOAD_BYTES`), attachment sets above ~32 MB raw binary cannot be restored through the HTTP JSON upload endpoint. Pair logical exports with **MongoDB Atlas automated snapshots and point-in-time recovery (PITR)** for larger datasets.
- **Legacy disk files:** Any pre-GridFS files stored only on a legacy server's `backend/uploads/` disk (without a GridFS record) are flagged as warnings/missing references in backups and are not automatically embedded until migrated to GridFS.

## Recovery Sequence

1. Freeze API writes and stop the background worker (`prisha-production-worker`).
2. Preserve current database, outbox, logs, and backup manifests.
3. Restore to an isolated MongoDB database first and run a dry-run validation before applying.
4. Verify indexes (`npm --prefix backend run mongodb:validate`), login, representative business flows, integer-paise totals, inventory, and GridFS attachment downloads.
5. Document accepted gaps before routing clients to the recovered service.

Legacy SQLite files are not deleted or modified by the application. Optional one-time migration is documented separately in [MIGRATION_MAP.md](MIGRATION_MAP.md).
