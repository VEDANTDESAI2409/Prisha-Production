const { app, BrowserWindow, ipcMain, Menu, shell, net, session, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const {
  applyDesktopAuthHeaders,
  checkServerHealth,
  hasExplicitDesktopTarget,
  isApprovedDownloadUrl,
  isApprovedNavigationUrl,
  parseDesktopConfigContent,
  resolveDesktopTargets,
  shouldClearDesktopTokenOnResponse,
} = require('./config');
const { createDesktopTokenStore } = require('./tokenStore');

function loadBundledDefaults() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'runtime-config.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      appUrl: typeof parsed.appUrl === 'string' ? parsed.appUrl.trim() : '',
      apiUrl: typeof parsed.apiUrl === 'string' ? parsed.apiUrl.trim() : '',
    };
  } catch {
    return { appUrl: '', apiUrl: '' };
  }
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function getTokenPath() {
  return path.join(app.getPath('userData'), 'desktop-session.enc');
}

const { loadDesktopToken, saveDesktopToken, clearDesktopToken } = createDesktopTokenStore({
  fs,
  getTokenPath,
  safeStorage,
});

function readSavedConfigRaw() {
  try {
    return fs.readFileSync(getConfigPath(), 'utf8');
  } catch {
    return null;
  }
}

function hasConfiguredServerTarget() {
  return hasExplicitDesktopTarget(readSavedConfigRaw(), process.env, loadBundledDefaults());
}

function loadConfig() {
  return parseDesktopConfigContent(readSavedConfigRaw(), process.env, loadBundledDefaults());
}

function saveConfig(cfg) {
  const normalized = resolveDesktopTargets(cfg, process.env);
  fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify(normalized, null, 2));
  return normalized;
}

function getElectronFetch() {
  return typeof net?.fetch === 'function' ? net.fetch.bind(net) : fetch;
}

function getConnectFileUrl() {
  return pathToFileURL(path.join(__dirname, 'connect.html')).href;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;
let sessionHooksRegistered = false;

function registerPartitionSecurityHooks() {
  if (sessionHooksRegistered) return;
  sessionHooksRegistered = true;

  const prishaSession = session.fromPartition('persist:prisha');

  prishaSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const cfg = loadConfig();
    const requestHeaders = applyDesktopAuthHeaders(
      details.url,
      details.requestHeaders,
      cfg,
      () => loadDesktopToken()
    );
    callback({ requestHeaders });
  });

  prishaSession.webRequest.onCompleted((details) => {
    const cfg = loadConfig();
    if (shouldClearDesktopTokenOnResponse(details.url, details.statusCode, cfg)) {
      clearDesktopToken();
    }
  });

  prishaSession.on('will-download', (event, item) => {
    const cfg = loadConfig();
    if (!isApprovedDownloadUrl(item.getURL(), cfg)) {
      event.preventDefault();
      item.cancel();
    }
  });
}

function createWindow() {
  const cfg = loadConfig();
  const targetUrl = cfg.appUrl;
  const iconPath = path.join(__dirname, 'assets', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#171717',
    title: 'Prisha Production',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      partition: 'persist:prisha',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      allowRunningInsecureContent: false,
    },
  });

  const menuTemplate = [
    {
      label: 'Prisha Production',
      submenu: [
        {
          label: 'Reload Workspace',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow && mainWindow.reload(),
        },
        {
          label: 'Change Server URL...',
          click: () => mainWindow && mainWindow.loadFile(path.join(__dirname, 'connect.html')),
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));

  const connectFileUrl = getConnectFileUrl();

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const currentCfg = loadConfig();
    if (!isApprovedNavigationUrl(url, currentCfg, connectFileUrl)) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const currentCfg = loadConfig();
      if (isApprovedDownloadUrl(url, currentCfg)) {
        mainWindow.webContents.downloadURL(url);
        return { action: 'deny' };
      }
      const target = new URL(url);
      if (target.protocol === 'https:') {
        shell.openExternal(url);
      }
    } catch {
      // ignore invalid URLs
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _desc, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (mainWindow && !mainWindow.webContents.getURL().endsWith('connect.html')) {
      mainWindow.loadFile(path.join(__dirname, 'connect.html'));
    }
  });

  if (!hasConfiguredServerTarget()) {
    mainWindow.loadFile(path.join(__dirname, 'connect.html'));
    return;
  }

  mainWindow.loadURL(targetUrl).catch(() => {
    mainWindow.loadFile(path.join(__dirname, 'connect.html'));
  });
}

app.whenReady().then(() => {
  registerPartitionSecurityHooks();
  const fetchImpl = getElectronFetch();
  ipcMain.on('prisha:get-config-sync', (event) => {
    event.returnValue = loadConfig();
  });
  ipcMain.handle('prisha:get-config', () => ({
    ...loadConfig(),
    configured: hasConfiguredServerTarget(),
  }));
  ipcMain.handle('prisha:test-server', (_evt, payload) => {
    const appUrl = typeof payload === 'string' ? payload : payload?.appUrl || payload?.serverUrl;
    const apiUrl = typeof payload === 'string' ? payload : payload?.apiUrl || '';
    return checkServerHealth(appUrl, apiUrl, fetchImpl);
  });
  ipcMain.handle('prisha:set-server-url', async (_evt, payload) => {
    const appUrl = typeof payload === 'string' ? payload : payload?.appUrl || payload?.serverUrl;
    const apiUrl = typeof payload === 'string' ? payload : payload?.apiUrl || '';
    const health = await checkServerHealth(appUrl, apiUrl, fetchImpl);
    const prev = loadConfig();
    const saved = saveConfig({ appUrl: health.appUrl, apiUrl: health.apiUrl });
    if (prev.apiUrl !== saved.apiUrl || prev.appUrl !== saved.appUrl) {
      clearDesktopToken();
    }
    if (mainWindow) await mainWindow.loadURL(saved.appUrl);
    return saved;
  });
  ipcMain.handle('prisha:set-auth-token', (_evt, token) => {
    return { saved: saveDesktopToken(token) };
  });
  ipcMain.handle('prisha:clear-auth-token', () => {
    clearDesktopToken();
    return { ok: true };
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
