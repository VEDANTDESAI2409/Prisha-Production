# SQLite to MongoDB Migration Map

This map is derived from `backend/src/db/schema.ts`, `backend/src/db/migrations.ts`, the Mongo collection registry, and the Mongo model/domain definitions. The migration utility is implemented, but no production snapshot, data import, or Atlas connection has been run.

## Conversion rules

- Every SQLite `id TEXT` primary key becomes Mongo `_id` with the same string. Foreign-key columns remain string IDs with the same values.
- `business_settings.id = 1` becomes `_id: "1"`; its numeric SQL `id` column is removed. `code_counters.key` becomes `_id`; the old `key` field is removed. `schema_migrations.version` becomes string `_id` and the numeric `version` field is retained for diagnostics.
- Nullable SQL values remain `null`; empty text remains empty text. JSON columns remain JSON text rather than being rewritten. The snapshot audit checks declared storage types and parses JSON text; incompatible storage values and malformed JSON block apply.
- `INTEGER`/`REAL` values remain JavaScript numbers. Monetary values remain integer paise. Date-only and timestamp columns remain their original text representation; the importer does not parse or reformat them.
- References, status enums, audit snapshots, movement history, file names/paths, and timestamps are preserved verbatim. SQLite foreign-key violations, target count/hash mismatches, financial mismatches, or inventory mismatches make reconciliation fail.

## Table and collection map

| SQLite table | Mongo collection | Key conversion | Notes |
| --- | --- | --- | --- |
| `admins` | `admins` | `id` → `_id` | Password, recovery, and reset token hashes are copied as sensitive records; no raw secrets are exported by the utility. |
| `admin_sessions` | `admin_sessions` | none | Source count is reported; target sessions are cleared/left empty. Owners must sign in again. No session hash is copied because continuity is not established for target session configuration. |
| `business_settings` | `business_settings` | numeric `id=1` → string `_id="1"` | JSON text/settings and paise defaults are preserved. |
| `code_counters` | `code_counters` | `key` → `_id` | Sequence numbers preserved. |
| `customers` | `customers` | `id` → `_id` | Customer codes/mobile values and active/demo flags preserved. |
| `orders` | `orders` | `id` → `_id` | Customer reference, status, category, source, dates, snapshots, and integer paise totals preserved. |
| `order_items` | `order_items` | `id` → `_id` | Order reference, quantity, sort order, and integer paise fields preserved. |
| `order_status_history` | `order_status_history` | `id` → `_id` | Admin and order references preserved. |
| `order_attachments` | `order_attachments` | `id` → `_id` | File path and metadata preserved; physical file copying is a separate command. |
| `karigars` | `karigars` | `id` → `_id` | Wage type/rate, JSON skills, active/demo flags preserved. |
| `karigar_assignments` | `karigar_assignments` | `id` → `_id` | Order/karigar references, rate, status, and dates preserved. |
| `work_tasks` | `work_tasks` | `id` → `_id` | Nullable assignment/karigar references and daily-notes JSON preserved. |
| `attendance` | `attendance` | `id` → `_id` | Karigar/date uniqueness, wage snapshot, earned paise, and admin references preserved. |
| `materials` | `materials` | `id` → `_id` | Quantity values and integer paise cost fields preserved. |
| `material_movements` | `material_movements` | `id` → `_id` | Source pool, movement type, quantity, cost, and history preserved. |
| `equipment_categories` | `equipment_categories` | `id` → `_id` | Names and tracking modes preserved. |
| `equipment` | `equipment` | `id` → `_id` | Category reference and total/available/issued/damaged/lost quantities preserved. |
| `equipment_movements` | `equipment_movements` | `id` → `_id` | Equipment/order references and movement history preserved. |
| `expenses` | `expenses` | `id` → `_id` | Receipt path, soft-delete flag, integer paise, and creator preserved. |
| `expense_audit_logs` | `expense_audit_logs` | `id` → `_id` | Previous/new JSON audit snapshots and reason preserved. |
| `customer_payments` | `customer_payments` | `id` → `_id` | Immutable payment rows, idempotency key, refund/reversal fields preserved. |
| `karigar_payments` | `karigar_payments` | `id` → `_id` | Immutable payouts, idempotency key, reversal and order references preserved. |
| `calendar_events` | `calendar_events` | `id` → `_id` | Optional order/karigar references and timestamps preserved. |
| `notifications` | `notifications` | `id` → `_id` | Read and historical delivery state preserved. `PENDING`/`PROCESSING` legacy notification records block apply because SQLite has no per-device outbox state for safe replay. |
| `fcm_device_tokens` | `fcm_device_tokens` | `id` → `_id` | Tokens are sensitive and copied only by the explicit protected import path; values are not printed. Consider revoking/re-registering tokens during cutover. |
| `activity_logs` | `activity_logs` | `id` → `_id` | Admin/entity references, JSON metadata, and timestamps preserved. |
| `schema_migrations` | `schema_migrations` | integer `version` → string `_id` | Version/name/checksum/applied timestamp preserved. |

## Mongo-only collections

`notification_outbox` and `scheduled_reminders` have no equivalent SQLite tables. The source snapshot records them as new target collections; they start empty. Historical notification records are retained. Existing outstanding delivery state is not synthesized into per-device jobs because doing so could duplicate external pushes.

## Data issues that block migration

The snapshot manifest reports incompatible SQLite storage classes, malformed JSON columns, and pending legacy notification deliveries without printing field contents. SQLite `PRAGMA foreign_key_check` and snapshot integrity are required. Unique index conflicts are checked by the deployment validator. Fix these against a copied/test database first, then generate a new snapshot and rerun dry-run/reconciliation.

## Sensitive data handling

The snapshot contains password/recovery hashes, audit data, and FCM tokens. Keep the snapshot, manifest, checkpoint, and reports on encrypted, access-controlled storage; on Windows, configure restrictive ACLs because POSIX file mode bits are not a complete ACL control. Never email or commit them. The migration does not copy admin sessions and does not print hashes or tokens.
