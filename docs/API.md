# Prisha Production — REST API Reference

Base URL: `/api`
Authentication: HttpOnly session cookie (`prisha_sid`) or `Authorization: Bearer <token>` (for native/desktop clients). All routes except `/api/auth/status`, `/api/auth/setup`, `/api/auth/login`, `/api/auth/forgot-password`, `/api/auth/reset-password`, and `/api/system/health` require an authenticated owner admin session.

## Authentication & Sessions (`/api/auth`)
- `GET /api/auth/status` — Setup status, current session validity, business name/logo, SMTP/FCM readiness.
- `POST /api/auth/setup` — Initial one-time owner admin creation (`403` once first admin exists). Returns Master Recovery Key once.
- `POST /api/auth/login` — Rate-limited login with username/email + password.
- `POST /api/auth/logout` — Revokes active session & clears `prisha_sid` cookie.
- `GET /api/auth/me` — Current admin & active sessions across devices.
- `POST /api/auth/change-password` — Updates password & optionally revokes other sessions.
- `POST /api/auth/regenerate-recovery-key` — Rotates Master Recovery Key.
- `POST /api/auth/forgot-password` — Issues reset code via SMTP (if configured) or validates Master Recovery Key.
- `POST /api/auth/reset-password` — Resets password and revokes prior sessions.
- `POST /api/auth/sessions/:id/revoke` — Revokes a specific session.

## Dashboard (`/api/dashboard`)
- `GET /api/dashboard?preset=month&startDate=...&endDate=...` — Real-DB 14 KPIs, monthly income vs expenses series, monthly profit series, status distribution, recent orders, upcoming deadlines, overdue alerts, low stock alerts, pending customer receivables, pending karigar salaries, and recent activity feed (`preset` supports `today`, `week`, `month`, `year`, `all`, `custom`).

## Customers (`/api/customers`)
- `GET /api/customers?search=&status=active|inactive|all` — Directory with order counts & billing/collection totals.
- `POST /api/customers` — Creates customer (`409` duplicate active mobile protection).
- `GET /api/customers/:id` — Profile, stats, orders, and payments.
- `PUT /api/customers/:id` — Updates customer details.
- `PATCH /api/customers/:id/status` — Soft deactivate / reactivate.

## Orders & Import (`/api/orders`)
- `GET /api/orders` — Filter by `search`, `orderType`, `orderSource`, `customerId`, `status`, `priority`, `startDate`, `endDate`, `overdueOnly`, `sortBy`, `sortDir`, `page`, `limit`.
- `POST /api/orders` — Creates order (auto-creates/links customer, line items, initial advance receipt, initial status history).
- `GET /api/orders/:id` — Full 13-tab order payload including `financials` P&L breakdown.
- `PUT /api/orders/:id` — Updates order & line items.
- `POST /api/orders/:id/status` — Transitions status (`NEW`..`DELIVERED` or `CANCELLED` with mandatory `cancelReason`) & logs history.
- `POST /api/orders/:id/duplicate` — Clones order into a new `NEW` draft.
- `POST /api/orders/:id/attachments` — Upload order attachment (`images`, `pdf`, `csv`, `xls/xlsx`).
- `DELETE /api/orders/:id/attachments/:attId` — Removes metadata inside transaction and safely unlinks verified physical file under `uploads/` if no other record references it.
- `GET /api/orders/import/template` — Downloads `.xlsx` import template.
- `POST /api/orders/import/parse` — Parses uploaded `.xlsx`/`.csv` file.
- `POST /api/orders/import/validate` — Validates rows & detects potential duplicates.
- `POST /api/orders/import/commit` — Atomically imports validated orders & advances.

## Karigars, Assignments, Tasks & Attendance
- `GET /api/karigars`, `POST /api/karigars`, `GET /api/karigars/:id`, `PUT /api/karigars/:id`, `PATCH /api/karigars/:id/status`
- `POST /api/karigars/assignments`, `PUT /api/karigars/assignments/:id` — Multi-karigar order assignments.
- `GET /api/tasks`, `POST /api/tasks`, `PUT /api/tasks/:id`, `DELETE /api/tasks/:id` — Order work tasks (0–100% progress + daily notes).
- `GET /api/attendance`, `POST /api/attendance/bulk`, `PUT /api/attendance/:id`, `GET /api/attendance/monthly-summary`

## Materials & Equipment Inventory
- `GET /api/materials`, `POST /api/materials`, `PUT /api/materials/:id`
- `GET /api/materials/movements`, `POST /api/materials/movements` — Transactional `STOCK_IN`, `ISSUED`, `RETURNED_UNUSED`, `CONSUMED`, `DAMAGED`, `LOST` with negative-stock prevention.
- `GET /api/equipment/categories`, `POST /api/equipment/categories`, `GET /api/equipment`, `POST /api/equipment`, `PUT /api/equipment/:id`, `GET /api/equipment/movements`, `POST /api/equipment/movements`

## Expenses & Payments
- `GET /api/expenses`, `POST /api/expenses` (supports `receipt` upload), `PUT /api/expenses/:id`, `GET /api/expenses/:id/audit`, `DELETE /api/expenses/:id`
- `GET /api/payments/customer`, `POST /api/payments/customer`, `POST /api/payments/customer/:id/reverse`
- `GET /api/payments/karigar`, `POST /api/payments/karigar`, `POST /api/payments/karigar/:id/reverse`

## Calendar, Notifications, Reports & Settings
- `GET /api/calendar?start=&end=&orderType=&status=`, `POST /api/calendar/events`, `PUT /api/calendar/events/:id`, `DELETE /api/calendar/events/:id` — Checks worker time-range overlap across `calendar_events`, active `karigar_assignments`, and incomplete `work_tasks` (`409` unless `allowConflict: true`).
- `GET /api/notifications?unreadOnly=&type=`, `POST /api/notifications/run-sweep`, `GET /api/notifications/logs`, `PATCH /api/notifications/:id/read`, `POST /api/notifications/read-all`, `POST /api/notifications/fcm-token`, `DELETE /api/notifications/fcm-token?token=`
- `GET /api/reports/:reportType` & `GET /api/reports/:reportType/export?format=xlsx|csv|pdf` — All 20 report types (`all-orders`, `new-orders`, `confirmed-orders`, `in-progress-orders`, `completed-orders`, `delivered-orders`, `cancelled-orders`, `overdue-orders`, `youtube-live-orders`, `event-production`, `customer-orders`, `customer-pending-payments`, `karigar-work-summary`, `karigar-attendance`, `karigar-salary-payout`, `material-stock`, `material-usage`, `equipment-inventory`, `expense-summary`, `profit-loss`).
- `GET /api/settings`, `PUT /api/settings`
- `GET /api/system/health`, `GET /api/system/search`, `GET /api/system/demo-status`, `POST /api/system/seed-demo`, `POST /api/system/clear-demo`, `GET /api/system/backup/json`, `GET /api/system/backup/db`, `GET /api/system/files/:filename`
