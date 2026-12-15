# Prisha Production — Windows Desktop App (Electron)

This wrapper connects directly to your hosted Prisha Production web app and backend API (sharing the exact same database, orders, GridFS files, crew attendance, inventory, and owner session as your mobile PWA and browser).

## Package & Security Configuration
- **App ID**: `com.prishaproduction.app`
- **Icon**: `assets/icon.png` (512×512 PNG, packaged for window icon and Windows NSIS/portable `.ico` generation)
- **Packaged Assets**: Strictly `main.js`, `config.js`, `preload.js`, `connect.html`, `package.json`, and `assets/**` via ASAR (`"asar": true`); no `.env` files, development secrets, or demo credentials are bundled.
- **Hardened WebPreferences**: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `allowRunningInsecureContent: false`.
- **Session & Upgrade Safety**: Server URL configuration (`desktop-config.json`) and Chromium `persist:prisha` cookies reside under Windows `%APPDATA%\Prisha Production`, and `nsis.deleteAppDataOnUninstall` is `false` so upgrading or reinstalling preserves server connection settings. Business data lives on the connected backend server.

## Single-Origin vs. Split-Origin (Vercel + Render) Configuration
- **Single-Origin / Local / Proxied:** Enter the server URL in `Frontend / App URL` (e.g., `http://127.0.0.1:5000`) and leave `Backend API URL` blank.
- **Split-Origin (Vercel Frontend + Render API without `/api` proxy):** Enter the Vercel URL in `Frontend / App URL` and the Render API URL in `Backend API URL`. Electron checks `/api/system/health` on the API URL, verifies the Frontend URL is reachable, loads the Frontend URL, and overrides `VITE_API_BASE_URL` at runtime via preload IPC (`getConfigSync` / `getConfig`).
- **Authenticated Requests & Downloads:** Main process injects `X-Client-Type: desktop-native` and OS-encrypted (`safeStorage`) `Authorization: Bearer <token>` exclusively on approved `apiUrl/api/*` requests via `webRequest.onBeforeSendHeaders`, never exposing tokens to renderer globals or `localStorage`. In-window navigation (`will-navigate`) is restricted to `appUrl` + `connect.html`, and downloads (`will-download`) are restricted to approved `blob:` / `/api/` origins.
- Environment overrides: `PRISHA_APP_URL` and optional `PRISHA_API_URL`.

## Run Locally & Test
1. Ensure your Prisha Production backend server is running (for example `http://127.0.0.1:5000`).
2. Install Electron dependencies:
   ```powershell
   cd desktop
   npm install
   ```
3. Run unit tests:
   ```powershell
   npm test
   ```
4. Launch the desktop app:
   ```powershell
   $env:PRISHA_APP_URL="http://127.0.0.1:5000"; npm start
   ```

## Build Unpacked App or Windows Installer & Portable `.exe`
Run on Windows 10/11 (or CI with Wine + NSIS `makensis` installed):
```powershell
cd desktop
npm install
npm run pack       # Unpacked build in desktop/dist-electron/win-unpacked/
npm run build:win  # NSIS installer + Portable .exe in desktop/dist-electron/
```
Installer outputs under `desktop/dist-electron/`:
- `Prisha Production-Setup-1.0.0.exe` (NSIS installer with custom directory selection, Desktop & Start Menu shortcuts)
- `Prisha Production-Portable-1.0.0.exe` (Portable standalone executable)

## Windows Verification Checklist
1. Install via `Prisha Production-Setup-1.0.0.exe` (or run the portable `.exe`) on Windows.
2. Launch app -> verify `connect.html` validates `/api/system/health` and connects to your live frontend/API URL(s).
3. Log in with your owner admin credentials and verify session persistence across app restart.
4. Create/view an order and verify it appears immediately in mobile/web browser connected to the same server.
5. Download an order attachment or report export and confirm authenticated download succeeds cleanly.
6. Re-run installer / upgrade over existing installation and confirm `desktop-config.json` and business records remain intact.
