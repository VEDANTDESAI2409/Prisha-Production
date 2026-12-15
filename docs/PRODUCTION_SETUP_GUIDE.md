# Prisha Production — Production Setup Guide (Render + Vercel + Atlas)

This guide covers exact provider configuration for deploying **Prisha Production** from `https://github.com/VEDANTDESAI2409/Prisha-Production` without activating paid hosting plans unnecessarily and while keeping the existing MongoDB Atlas business database intact.

---

## 1. MongoDB Atlas Preparation (Existing Database Preserved)

1. Keep your existing database (`prisha_production`) and existing administrator account intact — **do not** run demo seeds, clears, resets, or backup restores against production.
2. Under **MongoDB Atlas → Network Access**, configure IP allowlisting carefully:
   - Restrict access to your Render outbound IP addresses (available in Render → Service → Connect / Outbound IPs), or use temporarily scoped IP allowlisting during initial cutover verification.
   - Avoid leaving unrestricted `0.0.0.0/0` permanently enabled without Atlas security review.
3. Verify `MONGODB_URI` uses `mongodb+srv://...` and matches the cluster containing `prisha_production` (if omitted from URI path, set `MONGODB_DB_NAME=prisha_production`).

---

## 2. Step A — Deploy Backend API on Render (Free Web Service Plan)

Deploy via Blueprint (`render.yaml` already sets `plan: free` for `prisha-production-api` and keeps the paid worker commented out) **or** create a Web Service manually in the Render Dashboard:

| Setting | Exact Value |
|---|---|
| Repository | `VEDANTDESAI2409/Prisha-Production` (`main` branch) |
| Service Type | **Web Service** |
| Plan | **Free** (`$0/month` — spins down after 15 min idle) |
| Root Directory | `backend` *(also compatible if left blank at repo root)* |
| Runtime | Node (`NODE_VERSION=20`) |
| Build Command | `npm ci && npm run build` *(automatically installs locked backend/frontend deps including TypeScript devDeps even when `NODE_ENV=production` is set)* |
| Start Command | `npm start` *(runs `node dist/index.js`, binds `0.0.0.0` & Render `PORT`)* |
| Health Check Path | `/api/system/health` |

### Required Render Environment Variables
- `NODE_ENV` = `production`
- `NODE_VERSION` = `20`
- `TZ` = `Asia/Kolkata`
- `SESSION_TTL_HOURS` = `168`
- `SESSION_SECRET` = *(random 64+ hex characters — distinct from `COOKIE_SECRET`)*
- `COOKIE_SECRET` = *(random 64+ hex characters — distinct from `SESSION_SECRET`)*
- `MONGODB_URI` = *(your existing MongoDB Atlas URI)*
- `MONGODB_DB_NAME` = `prisha_production`
- `CORS_ORIGIN` = *(your deployed Vercel HTTPS URL, e.g. `https://<your-vercel-app>.vercel.app`, with **no trailing slash or path**)*
- `COOKIE_SAME_SITE` = `lax` *(recommended when using Vercel `/api/*` rewrite below)* — or omit if unproxied so HTTPS defaults to `none` + `Partitioned`

### Optional Integrations (Leave Blank Unless Ready)
- **SMTP Email Password Recovery:** `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
- **Firebase Cloud Messaging (Server):** `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`

Record your assigned Render URL (for example `https://prisha-production-api-xxxx.onrender.com`) and verify `GET https://<your-render-url>/api/system/health` returns HTTP `200` with `"database": { "ok": true }` and `"gridfs": { "ok": true }`.

---

## 3. Step B — Deploy Frontend on Vercel (Hobby / Free Plan)

1. In **Vercel → Add New Project**, import `VEDANTDESAI2409/Prisha-Production`.
2. Configure Project Settings:

| Setting | Exact Value |
|---|---|
| Root Directory | `frontend` |
| Framework Preset | `Vite` |
| Install Command | `npm install` (or default `npm ci`) |
| Build Command | `npm run build` |
| Output Directory | `dist` |

### Recommended Same-Origin `/api/*` Proxy Configuration (First-Party Cookies)
Once your real Render backend URL is live, update `frontend/vercel.json` so `/api/(.*)` proxies to Render **before** the SPA fallback rewrite (`/(.*)` → `/index.html`):

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": "vite",
  "buildCommand": "npm run build",
  "outputDirectory": "dist",
  "rewrites": [
    {
      "source": "/api/(.*)",
      "destination": "https://<YOUR-ACTUAL-RENDER-SERVICE>.onrender.com/api/$1"
    },
    {
      "source": "/(.*)",
      "destination": "/index.html"
    }
  ]
}
```

- With `/api/*` proxy enabled: leave `VITE_API_BASE_URL` **blank** in Vercel, set `COOKIE_SAME_SITE=lax` on Render, and set `CORS_ORIGIN` on Render to your exact Vercel `https://...vercel.app` origin. This avoids Safari/Firefox third-party cookie restrictions cleanly.
- *(Alternative without `/api/*` proxy)*: leave `frontend/vercel.json` as SPA-only and set `VITE_API_BASE_URL=https://<YOUR-ACTUAL-RENDER-SERVICE>.onrender.com` in Vercel Environment Variables (Electron desktop still supports both topologies).
- **Optional Web Push Variables (Public Browser Config Only):** `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_VAPID_KEY`.

3. Check Vercel's current Hobby plan terms to confirm your business/commercial usage complies; if commercial usage requires Vercel Pro, approve the plan before upgrading.

---

## 4. Background Worker Hosting Note (Free vs. Paid)

- `render.yaml` keeps `prisha-production-worker` **disabled/commented** so deploying does not activate a paid Render subscription without owner approval.
- On the **Free** Render web-service plan, the API sleeps after ~15 minutes of inactivity and does **not** run the continuous background worker (`npm run worker:mongodb`).
- Therefore, automated unattended 24/7 scheduled reminders (2-day due alerts, overdue alerts, low-stock sweeps) and FCM outbox dispatch will **not** run continuously until a paid always-on Background Worker plan (`$7/month` Render minimum) is approved and deployed.
