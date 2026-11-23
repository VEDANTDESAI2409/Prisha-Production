# MongoDB Backup and Recovery

The protected `GET /api/system/backup/json` endpoint produces a versioned, checksummed MongoDB logical backup. It includes business collections and deliberately excludes administrator credentials, sessions, device tokens, and notification outbox state. The backup is materialized in memory and does not contain physical upload files.

The protected legacy `/api/system/backup/db` endpoint does not return a SQLite file; use the JSON backup or a MongoDB provider-native backup. Configure Atlas automated backups and point-in-time recovery according to the deployment's retention and recovery needs. Keep upload storage in a separately protected backup set because order/expense documents store file metadata and paths, while files remain on disk.

Restore helpers validate the checksum, manifest, string IDs, singleton settings, and administrator references. They default to dry-run and require explicit `RESTORE_MONGODB_BACKUP` confirmation for transactional restore. Restore into an isolated database first. A backup without its upload files is incomplete.

Recovery sequence:

1. Freeze API writes and stop the worker.
2. Preserve current database, outbox, upload files, logs, and backup manifests.
3. Restore to an isolated MongoDB target without overwriting the only surviving source.
4. Verify indexes, login, representative business flows, integer-paise totals, inventory, and upload hashes.
5. Document accepted gaps before routing clients to the recovered service.

Legacy SQLite files are not deleted or modified by the application. Optional one-time migration is documented separately in [MIGRATION_MAP.md](MIGRATION_MAP.md).
