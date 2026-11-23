# Production Deployment Preparation

This repository is prepared for a Render API and worker, a Vercel static frontend, and MongoDB Atlas. The checked-in configuration does not deploy services or run migrations. Render Blueprint auto-deploy is disabled until the owner reviews the service setup.

## Render services

`render.yaml` defines two services with `backend/` as the root directory:

- `prisha-production-api`: `npm ci && npm run build`, then `npm start`. It listens on Render's assigned `PORT` and uses `/api/system/health` as a database readiness check. MongoDB/index initialization completes before the listener opens.
- `prisha-production-worker`: `npm ci && npm run build`, then `npm run worker:mongodb`. It is a background worker with no public HTTP endpoint. It claims leased reminder and notification work; the API does not start a second worker. Leave it at one instance unless queue lease and sweep behavior are reviewed for the desired concurrency.

The Blueprint generates separate session and cookie secrets for each process and asks for the Mongo URI and API CORS origin through Render's secret prompt. Enter the same Mongo URI for both services. Do not store secrets in the Blueprint. Optional SMTP variables belong on the API; optional FCM server variables belong on the worker (and API only if an API feature directly needs them).

The health endpoint responds `200` only when MongoDB is reachable and `503` otherwise. It returns readiness and integration configuration state, never credentials. The API sets Express `trust proxy` to one proxy hop and marks session cookies Secure when the request is HTTPS. Browser cookies are credentialed and cross-origin CORS must list the exact frontend HTTPS origin.

## Vercel frontend

Set the Vercel project's Root Directory to `frontend`. `frontend/vercel.json` uses `npm run build`, `dist`, and an SPA fallback rewrite. The existing service worker remains at `/sw.js`, retains the web app shell, and deliberately does not cache API requests.

Set `VITE_API_BASE_URL` in Vercel's Production environment to the Render API origin (origin only, with no `/api` suffix), for example the service's actual HTTPS origin once Render creates it. The client appends existing `/api/...` paths and continues using credentialed fetch requests. No Render URL is guessed or hardcoded here.

Use a custom frontend and API hostname under the same registrable domain for reliable browser cookie behavior, such as `app.example.com` and `api.example.com`. Configure `CORS_ORIGIN` to the exact frontend origin. The generated `onrender.com` and `vercel.app` defaults are different sites; third-party cookie restrictions vary by browser even though this app requests Secure, `SameSite=None`, partitioned cookies.

## Environment variables used by the application

Required for the Render API and worker:

- `MONGODB_URI`: Atlas URI, with the database path and access limited to the deployment. The same target is required on both services.
- `NODE_ENV=production`.
- `SESSION_SECRET` and `COOKIE_SECRET`: distinct random values, each at least 32 characters. Render generates these for each service.
- `CORS_ORIGIN`: comma-separated exact origins; production requires HTTPS origins without paths. Set this on the API.
- `PORT`: assigned by Render; do not set a conflicting fixed port.

Optional backend variables actually used in code:

- `HOST` (defaults to `0.0.0.0`), `TZ` (defaults to `Asia/Kolkata`), and `SESSION_TTL_HOURS` (defaults to `168`).
- SMTP recovery: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
- FCM worker delivery: `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`.

Optional Vercel frontend variables actually used in code:

- `VITE_API_BASE_URL`: Render API origin; required for the deployed static frontend.
- Firebase web push: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, and `VITE_FIREBASE_VAPID_KEY`.

`.env.example` contains blank secret fields and local-only placeholders. `VITE_` values are embedded in the public browser bundle; they must never contain server secrets. Do not configure migration variables in production runtime.

## Upload persistence blocker

Multer writes attachments and expense receipts to `backend/uploads` using generated filenames. Spreadsheet imports use memory storage. Order attachment metadata stores the filename in MongoDB and `/api/system/files/:filename` serves it after admin authentication. Deleting an order attachment removes its local file after deleting metadata. Expense receipt paths are stored with expense records, but the expense archive flow does not remove the physical file. MongoDB JSON backups include attachment metadata and receipt paths, not the physical file bytes.

Render's service filesystem is ephemeral unless a persistent disk is configured. The app has no storage abstraction/provider integration yet, so uploaded files can disappear after a restart or deploy. Do not deploy production uploads until durable storage is selected and existing files are migrated. Never make business receipts or order attachments public by default; preserve authenticated downloads or use short-lived signed URLs.

| Option | Cost considerations | Security | Migration effort | Typical variables |
| --- | --- | --- | --- | --- |
| Cloudinary | Free tier currently includes 25 monthly credits shared across transformations, storage and bandwidth; paid plans start at $99/month on the current pricing page. Usage mix can consume credits quickly. | Keep API secret on backend; use signed uploads and authenticated/signed delivery for private files. Image/video features are useful but are not central to these PDF/receipt uploads. | Medium to high: replace disk upload, metadata URLs, download authorization, and deletion; bulk migrate files and update database paths. | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |
| Amazon S3 | Pay-as-you-go storage, requests, retrieval and data transfer; no minimum charge, but internet egress can be a material variable cost. Use the AWS calculator for the chosen region and traffic. | Private bucket, least-privilege IAM, encryption, and short-lived presigned downloads. Strong controls, but more IAM setup. | Medium: S3 SDK upload/download/delete adapter and migration of existing files/metadata. | `AWS_REGION`, `AWS_S3_BUCKET`, `AWS_ACCESS_KEY_ID`/role credentials, `AWS_SECRET_ACCESS_KEY` when using static credentials |
| Cloudflare R2 | Current Standard pricing lists $0.015/GB-month, $4.50/million Class A and $0.36/million Class B operations; includes 10 GB-month, 1m Class A and 10m Class B per month. Internet egress is free. | Private bucket with backend-signed upload/download URLs; do not expose the S3-compatible credentials or bucket publicly. | Medium: similar S3-compatible object adapter and metadata migration; configure endpoint, account and bucket. | `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, optional `R2_PUBLIC_BASE_URL` only if public delivery is deliberately enabled |

R2 is a reasonable first option to evaluate for this app's private, non-transforming documents because it offers S3 compatibility and no internet egress charges. This is a recommendation for owner review only; no storage vendor has been integrated or selected.

## Dependencies and verification

`npm audit` is run separately in `backend/` and `frontend/` because the root package has no workspaces. Dependency audit results and remaining advisories are recorded in the Phase 5 review report. No database connection, migration, or seed is run by the verification commands.

Before production, verify these settings in a non-production Atlas database and the provider dashboards. Do not deploy until the file storage option, custom hostnames, production origins, Firebase/SMTP settings, and all dependency advisories are reviewed.
