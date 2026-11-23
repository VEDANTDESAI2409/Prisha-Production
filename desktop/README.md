# Prisha Production — Windows Desktop App (Electron)

This wrapper connects directly to your hosted Prisha Production server (sharing the exact same database, orders, crew attendance, inventory, and owner session as your mobile PWA and browser).

## Package & Security Configuration
- **App ID**: `com.prishaproduction.app`
- **Icon**: `assets/icon.png` (512×512 PNG, packaged for window icon and Windows NSIS/portable `.ico` generation)
- **Packaged Assets**: Strictly `main.js`, `preload.js`, `connect.html`, `package.json`, and `assets/**` via ASAR (`"asar": true`); no `.env` files, development secrets, or demo credentials are bundled.
- **Session & Upgrade Safety**: Server URL configuration (`desktop-config.json`) and Chromium `persist:prisha` cookies reside under Windows `%APPDATA%\Prisha Production`, and `nsis.deleteAppDataOnUninstall` is `false` so upgrading or reinstalling preserves server connection settings. Business data lives on the connected backend server.

## Run Locally (Development)
1. Ensure your Prisha Production backend server is running (for example `http://127.0.0.1:5000`).
2. Install Electron dependencies:
   ```bash
   cd desktop
   npm install
   ```
3. Launch the desktop app:
   ```bash
   PRISHA_APP_URL=http://127.0.0.1:5000 npm start
   ```

## Build Windows Installer & Portable `.exe`
Run on Windows 10/11 (or CI with Wine + NSIS `makensis` installed):
```bash
cd desktop
npm install
npm run build:win
```
Outputs under `desktop/dist-electron/`:
- `Prisha Production-Setup-1.0.0.exe` (NSIS installer with custom directory selection, Desktop & Start Menu shortcuts)
- `Prisha Production-Portable-1.0.0.exe` (Portable standalone executable)

## Windows Verification Checklist
1. Install via `Prisha Production-Setup-1.0.0.exe` (or run the portable `.exe`) on Windows.
2. Launch app -> verify `connect.html` validates `/api/system/health` and connects to your live backend URL.
3. Log in with your owner admin credentials and verify session persistence across app restart.
4. Create/view an order and verify it appears immediately in mobile/web browser connected to the same server.
5. Download an order attachment or report export and confirm authenticated download succeeds cleanly.
6. Re-run installer / upgrade over existing installation and confirm `desktop-config.json` and business records remain intact.
