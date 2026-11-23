# MongoDB-only Dependency Map and Completion Audit

This dependency map was completed before runtime SQLite removal. Each former SQL area now uses MongoDB services/adapters.

| Area | MongoDB implementation | API integration |
| --- | --- | --- |
| Connection, transactions, indexes | `db/mongo/connection.ts`, `indexes.ts`, `collections.ts` | Startup initializes Mongo and indexes; shutdown closes client |
| Authentication, sessions, settings | `domains/authentication.ts`, `domains/settings.ts`, `domains/demo.ts` | Auth and settings routes |
| Customers, karigars, orders and attachments | `domains/customers.ts`, `karigars.ts`, `orders.ts`, `assignments.ts`, `files.ts` | Corresponding routes and order import handlers |
| Tasks, attendance, calendar | `domains/tasks.ts`, `attendance.ts`, `calendar.ts`, `schedule.ts` | Corresponding routes |
| Materials and equipment | `domains/materials.ts`, `equipment.ts` | Stock/equipment movement routes |
| Expenses, customer payments, payroll | `domains/finance.ts` | Expense and payment routes; reports/dashboard use same ledger calculations |
| Reports and dashboard | `domains/reports.ts`, `dashboard.ts` | Report/export and dashboard routes |
| Notifications and reminders | `domains/notifications.ts`, `reminders.ts` | Notification API and separate worker |
| Backup, recovery, operations | `domains/backup.ts`, `system.ts` | Protected export/restore and health routes |
| Legacy migration | `db/migration/` | Explicit CLI only; never imported by runtime |

The SQLite connection/schema/migration/seed files and SQL service implementations have been removed from application runtime. The old SQLite database files are not touched. `@libsql/client` remains only as a dev dependency required by the explicit legacy snapshot tool; no libSQL package is a production dependency.

MongoDB demo-data seed and cleanup now use MongoDB domain operations; cleanup removes only records explicitly tagged `is_demo: 1` and their dependent records. No live Atlas connection has been used for this audit.
