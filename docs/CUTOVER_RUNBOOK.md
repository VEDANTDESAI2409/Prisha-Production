# Legacy SQLite Migration Procedure

The application runtime is MongoDB-only. Legacy SQLite migration is an optional, explicit operation; normal startup never reads, modifies, or imports the legacy database. Do not run production migration as part of this implementation.

For an owner-approved one-time migration:

1. Make an immutable, protected copy of the legacy SQLite database and uploads. Keep the original files unchanged.
2. Set `MIGRATION_SOURCE_DATABASE_URL` to the copy using a local `file:` URL, plus `MIGRATION_SNAPSHOT_PATH` and `MIGRATION_REPORT_PATH`.
3. Run `npm --prefix backend run migration:snapshot`, then `migration:dry-run`. Inspect validation, unsupported records, count checks, financial reconciliation, and index conflicts.
4. Use a fresh, isolated MongoDB database and configure `MONGODB_URI`. The URI must include its database path.
5. Apply only after separate owner approval, with a protected checkpoint path and the exact explicit confirmation shown by the CLI. Reconcile and verify in isolation before any production routing decision.
6. Migrate physical upload files separately using the documented file migration command. Verify hashes and references.

The importer refuses unsafe source/target conditions and is never called from application startup. It does not delete SQLite files or automatically overwrite an existing Mongo database. See [MIGRATION_MAP.md](MIGRATION_MAP.md) and [BACKUP_RECOVERY.md](BACKUP_RECOVERY.md).
