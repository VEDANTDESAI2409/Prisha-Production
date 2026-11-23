# PRISHA PRODUCTION
**One Business. One Account. Every Device.**

A business operations app for orders, crew attendance and payroll, inventory, expenses, payments, scheduling, reminders, and reports. The backend is MongoDB-only; React, Electron, and the installable PWA use the same backend API.

## Tech Stack
- **Backend:** Node.js, Express 4, TypeScript, MongoDB Node driver 7, Zod, bcryptjs, ExcelJS, PDFKit, Helmet
- **Frontend:** React 18, TypeScript, Vite 6, Tailwind CSS v4, Recharts, Firebase Web Push (optional), installable PWA
- **Desktop:** Windows Electron wrapper in `desktop/`

## Windows PowerShell quick start

1. Copy `.env.example` to `.env` and set `MONGODB_URI` to the Atlas URI for a replica-set deployment. Include the database name in the URI path. Never commit `.env` or share its value in chat.
2. Install and build:

```powershell
npm run install:all
npm run build
```

3. Start the backend and open `http://localhost:5000`:

```powershell
npm start
```

For local development, run `npm run dev`. The backend and frontend both use the same MongoDB-backed API. MongoDB connection/index initialization occurs during backend startup; no legacy data is imported automatically.

## Architecture and deployment target

- **Vercel:** hosts the React/Vite frontend. API calls currently use relative `/api/...` paths, so a separate Vercel deployment needs a Vercel rewrite/proxy to the Render API or a reviewed API-base configuration before deployment.
- **Render Web Service:** runs the Express API (`npm start`) and connects to MongoDB Atlas using `MONGODB_URI`.
- **Render Background Worker:** runs `npm --prefix backend run worker:mongodb` from the compiled backend and uses the same Atlas database.
- **MongoDB Atlas:** the single application database. Use a replica-set-compatible deployment for transactions.
- **Electron:** the desktop wrapper connects to the backend HTTP URL; it does not access MongoDB directly.

This repository is prepared for that topology but does not include Render/Vercel deployment manifests or perform deployment.

## Frontend, backend, and desktop commands

```powershell
# Frontend development server
npm --prefix frontend run dev

# Backend development server (requires MONGODB_URI)
npm --prefix backend run dev

# Desktop development (with the backend running)
npm --prefix desktop install
npm --prefix desktop start
```

The desktop connection URL can be selected with `PRISHA_APP_URL`; otherwise it opens the local backend URL. See [desktop/README.md](desktop/README.md) before packaging.

## Environment variables

- `MONGODB_URI` — required by the API and worker; keep it only in a local `.env` or deployment secret store.
- `PORT`, `HOST`, `NODE_ENV`, `TZ` — backend runtime settings.
- `SESSION_SECRET`, `COOKIE_SECRET`, `SESSION_TTL_HOURS`, `CORS_ORIGIN` — session and browser security settings.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — optional backend email recovery.
- `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` — optional backend push delivery.
- `VITE_FIREBASE_*` — optional public Firebase Web Push build settings; these are not server credentials.

See [docs/SETUP.md](docs/SETUP.md) for requirements and the complete configuration notes.

**Never commit `.env` files, database files, uploads, backups containing business records, or private credentials.** `.env.example` contains no live connection string.

## Background worker

Build the backend, then run the worker in a separate PowerShell window or supervised process:

```powershell
npm --prefix backend run build
npm --prefix backend run worker:mongodb
```

The worker uses the same `MONGODB_URI`. It processes scheduled reminders and optional FCM deliveries.

## Verification

```powershell
npm run typecheck
npm test
npm run build
```

MongoDB-focused tests use mocks. No live Atlas connection is made by these commands.

## Documentation

- [MongoDB setup and architecture](docs/MONGODB.md)
- [Windows setup and operations](docs/SETUP.md)
- [MongoDB schema and financial integrity](docs/SCHEMA.md)
- [REST API reference](docs/API.md)
- [MongoDB backup and recovery](docs/BACKUP_RECOVERY.md)
- [Background worker](docs/WORKER_DEPLOYMENT.md)
- [Explicit legacy SQLite migration](docs/MIGRATION_MAP.md) (manual, optional, never part of startup)
- [Electron wrapper](desktop/README.md)
