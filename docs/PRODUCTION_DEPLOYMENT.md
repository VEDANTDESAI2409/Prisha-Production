# Production Deployment

Production backend, browser/PWA, Electron clients, and worker use one backend API backed by MongoDB Atlas. No SQLite provider or automatic legacy import is part of the runtime.

Before deployment:

- Configure `MONGODB_URI` in the secret manager. Include the database path; transactions require replica-set-compatible topology.
- Set separate strong `SESSION_SECRET` and `COOKIE_SECRET` values and the exact HTTPS `CORS_ORIGIN` allowlist.
- Configure uploads as durable protected storage and back them up with MongoDB backups.
- Build and verify with `npm run typecheck`, `npm test`, and `npm run build`.
- Verify Atlas connectivity, index creation, transaction behavior, backups, and the separate worker in a non-production environment.

No public deployment or production data migration is performed by the repository setup commands. The optional legacy migration CLI remains explicit and separately documented.
