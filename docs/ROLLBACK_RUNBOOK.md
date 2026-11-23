# Recovery and Rollback

The application runtime has one persistence backend: MongoDB. Do not switch a MongoDB deployment to SQLite as a rollback action; that would discard newer MongoDB writes. Recover through the configured MongoDB provider backup or a validated MongoDB logical backup, and restore physical upload files from the matching backup set.

For an approved legacy SQLite migration, retain an immutable SQLite copy and its uploads. The migration utility is explicit and never part of application startup. If migration validation fails, stop before apply and correct the copied source or target. Do not delete or modify the original legacy files.

For an incident, freeze API and worker writes, preserve database/outbox/upload state, restore to an isolated MongoDB target, verify indexes and business/financial invariants, then route clients only after the accepted recovery point is documented.
