const { app, BrowserWindow, ipcMain, Menu, shell, net } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULT_URL = normalizeServerUrl(process.env.PRISHA_APP_URL || 'http://127.0.0.1:5000');

function getConfigPath() {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function normalizeServerUrl(url) {
  const clean = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error('Server URL must start with http:// or https://');
  }
  const parsed = new URL(clean);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Unsupported URL protocol');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Server URL must not include credentials, query parameters, or a fragment');
  }
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase());
  if (parsed.protocol === 'http:' && !localHost) {
    throw new Error('Remote server URLs must use HTTPS');
  }
  return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname);
}

function loadConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return { serverUrl: normalizeServerUrl(parsed.serverUrl) };
  } catch {
    return { serverUrl: DEFAULT_URL };
  }
}

function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify(cfg, null, 2));
}

async function checkServerHealth(serverUrl) {
  const clean = normalizeServerUrl(serverUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const fetchFn = typeof net?.fetch === 'function' ? net.fetch.bind(net) : fetch;
    const res = await fetchFn(`${clean}/api/system/health`, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Server responded with HTTP ${res.status}`);
    }
    const json = await res.json();
    if (!json || typeof json.service !== 'string') {
      throw new Error('Server did not return valid Prisha Production health metadata');
    }
    return { ok: true, serverUrl: clean, health: json };
  } finally {
    clearTimeout(timeout);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;

function createWindow() {
  const cfg = loadConfig();
  const targetUrl = cfg.serverUrl || DEFAULT_URL;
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

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const currentCfg = loadConfig();
      const target = new URL(url);
      const serverOrigin = new URL(currentCfg.serverUrl || DEFAULT_URL).origin;
      // Same-server downloads/files keep authenticated Electron session cookies
      if (target.origin === serverOrigin && target.pathname.startsWith('/api/')) {
        mainWindow.webContents.downloadURL(url);
        return { action: 'deny' };
      }
      if (target.protocol === 'https:' || target.protocol === 'http:') {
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

  mainWindow.loadURL(targetUrl).catch(() => {
    mainWindow.loadFile(path.join(__dirname, 'connect.html'));
  });
}

app.whenReady().then(() => {
  ipcMain.handle('prisha:get-config', () => loadConfig());
  ipcMain.handle('prisha:test-server', (_evt, url) => checkServerHealth(url));
  ipcMain.handle('prisha:set-server-url', async (_evt, url) => {
    const clean = normalizeServerUrl(url);
    await checkServerHealth(clean);
    saveConfig({ serverUrl: clean });
    if (mainWindow) await mainWindow.loadURL(clean);
    return { serverUrl: clean };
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
