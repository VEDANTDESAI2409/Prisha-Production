# Setup and Operations

## Configure MongoDB

Copy the repository `.env.example` to `.env` in the project root. Set `MONGODB_URI` to the MongoDB Atlas connection URI and include the desired database name in the URI path. If the path is omitted, the application uses `prisha_production`. The cluster must support replica-set transactions. Never commit the URI or print it in logs.

Set distinct `SESSION_SECRET` and `COOKIE_SECRET` values of at least 32 characters for production. Add an exact HTTPS `CORS_ORIGIN` allowlist for separately hosted frontends. SMTP and Firebase credentials are optional and remain backend-only.

## Build and start (PowerShell)

```powershell
npm run install:all
npm run build
npm start
```

Development mode:

```powershell
npm run dev
```

Backend startup validates `MONGODB_URI`, connects to MongoDB, initializes registered indexes, and then listens. It never imports legacy SQLite data. Shutdown closes the MongoDB client. Transaction-dependent features require a replica set or compatible sharded deployment.

## Desktop, PWA, and worker

The Electron app connects to the same HTTP backend; it does not contain a database. The PWA and browser app use the same API. For background reminders and optional push delivery, build and run a separate worker:

```powershell
npm --prefix backend run build
npm --prefix backend run worker:mongodb
```

## First owner setup

Open the app and complete Initial Owner Setup. Save the displayed Master Recovery Key securely. Public setup is disabled after the first administrator is created. Optional demo records are stored in MongoDB and can be removed from Settings without affecting non-demo records.

## Checks

```powershell
npm run typecheck
npm test
npm run build
```

Tests use MongoDB mocks and do not count as live Atlas verification. Optional migration tools are separate commands and require explicit paths and confirmation. See [MIGRATION_MAP.md](MIGRATION_MAP.md).
