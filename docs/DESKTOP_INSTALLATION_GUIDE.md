# Prisha Production — Windows Desktop Installation & Connection Guide

## 1. Release Artifacts Generated

Generated under `desktop/dist-electron/` (Electron `45.7.0`, Electron Builder `26.18.1`, Windows x64):

| Artifact | Path | Size | Code Signing Status |
|---|---|---|---|
| **Windows NSIS Installer** | `desktop/dist-electron/Prisha Production-Setup-1.0.0.exe` | 121,403,913 bytes (~115.8 MB) | **Unsigned** |
| **Windows Portable Executable** | `desktop/dist-electron/Prisha Production-Portable-1.0.0.exe` | 110,476,394 bytes (~105.4 MB) | **Unsigned** |
| **Unpacked Runtime Directory** | `desktop/dist-electron/win-unpacked/Prisha Production.exe` | 250,777,088 bytes (~239.2 MB) | **Unsigned** |

> **SmartScreen Disclosure:** Because no EV/Authenticode code-signing certificate is configured, Windows Defender SmartScreen may display *"Windows protected your PC"* on first launch. Click **More info → Run anyway** only on binaries you built or distributed directly.

---

## 2. Installing & Launching on Windows

1. **Installer option:** Run `Prisha Production-Setup-1.0.0.exe`, choose an install folder (optional), and launch **Prisha Production** from the Desktop or Start Menu shortcut.
2. **Portable option:** Copy `Prisha Production-Portable-1.0.0.exe` to any folder and run it directly without installation.
3. Configuration and encrypted session tokens are stored securely under `%APPDATA%\Prisha Production\` and preserved across app updates (`deleteAppDataOnUninstall: false`).

---

## 3. Connecting to Your Hosted Production Server

On first launch, the desktop app pre-configures your live hosted production URLs from `desktop/runtime-config.json`:
- **Frontend / App URL:** `https://prisha-production-theta.vercel.app`
- **Backend API URL:** `https://prisha-production-1.onrender.com`
*(It does **not** require a local backend or `localhost` to be running.)*

### Case A — Using Vercel Same-Origin `/api/*` Proxy *(Recommended)*
- **Frontend / App URL:** `https://<your-vercel-app>.vercel.app`
- **Backend API URL:** *(leave blank)*
- Click **Verify & Open Workspace**. Electron verifies `GET https://<your-vercel-app>.vercel.app/api/system/health` (`200`), loads the hosted app, and stores your server config cleanly.

### Case B — Separate Vercel & Render Domains *(Without `/api` Proxy)*
- **Frontend / App URL:** `https://<your-vercel-app>.vercel.app`
- **Backend API URL:** `https://<your-render-api>.onrender.com`
- Click **Verify & Open Workspace**. Electron verifies `/api/system/health` on Render and reachability of Vercel, injects `apiUrl` securely via preload IPC, and routes `X-Client-Type: desktop-native` + OS-encrypted (`safeStorage`) `Authorization: Bearer` tokens strictly to your Render API origin.

### Local Development / Offline LAN Override
- To switch servers anytime: press menu **Prisha Production → Change Server URL...**.
- For local PC testing (`npm start`), enter `http://127.0.0.1:5000` (local HTTP is permitted exclusively for `localhost` / `127.0.0.1`; remote URLs require `HTTPS`).

---

## 4. Security Architecture Preserved

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `allowRunningInsecureContent: false`.
- Tokens encrypted at rest via Chromium `safeStorage` (`desktop-session.enc`) and never exposed to renderer `localStorage`, `sessionStorage`, or `window` globals.
- Automatically clears stored Bearer token on `/api/auth/logout`, HTTP `401` expiry responses, or changing server URLs.
- Navigation restricted to configured `appUrl` + `connect.html`; downloads restricted to approved `blob:` and `/api/` origins.
