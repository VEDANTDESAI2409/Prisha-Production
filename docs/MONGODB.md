# MongoDB-only Architecture

All application business APIs use MongoDB-backed domain services. The backend is the only database client: browser, PWA, and Electron clients communicate through the HTTP API. The worker shares the backend's MongoDB deployment. No SQLite fallback exists.

## Configuration and lifecycle

Set one environment variable, `MONGODB_URI`, in the local `.env`. Include the database name in the URI path; if it is omitted, the application uses `prisha_production`. The URI is validated at startup and never included in API responses or logs. A missing or malformed URI stops startup with a sanitized error. Atlas must support replica-set transactions.

`initializeMongoServices()` explicitly connects and creates registered indexes during API/worker startup. `closeMongoServices()` closes the client during shutdown. Merely importing modules does not connect. The Mongo driver uses its connection pool defaults. Transaction helpers pass the driver's `ClientSession` to operations and end each session in `finally`.

## Domain coverage

The domain layer covers authentication and sessions, settings, customers, orders/items/history/attachments, karigars/assignments/tasks/attendance, materials and equipment movements, calendar, finance and audit, notifications and FCM tokens, reminders, dashboard, reports, backup/restore, and system health. IDs and references remain strings. API serializers translate `_id` to `id`; money is stored as integer paise.

Payment creation is idempotent and transactional. Refunds and reversals retain ledger history. Stock movements and counters update atomically. Expense edits and archive operations retain audit snapshots. Reminder and notification workers use durable leases and retries.

## Collections and indexes

`backend/src/db/mongo/collections.ts` is the collection registry; `backend/src/db/mongo/indexes.ts` defines idempotent initialization. Indexes cover unique business codes, sessions and reset tokens, attendance uniqueness, payment idempotency, expense codes, notification deduplication and device tokens, outbox delivery IDs, reminder keys, and common relationship/date/status queries. Index initialization is part of startup. It has only been exercised with mocked database handles in this workspace, not against Atlas.

## Tests and legacy migration

`npm --prefix backend test` runs infrastructure, domain, and migration tests against mocks. They are not live MongoDB verification. The explicit SQLite-to-Mongo migration CLI is isolated under `backend/src/db/migration/`; it is never imported by application startup and does not run automatically. It uses a dev-only libSQL package for an explicitly selected legacy local snapshot. See [MIGRATION_MAP.md](MIGRATION_MAP.md).
