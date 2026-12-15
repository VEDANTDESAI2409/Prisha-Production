const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  applyDesktopAuthHeaders,
  checkServerHealth,
  hasExplicitDesktopTarget,
  isApprovedApiRequestUrl,
  isApprovedDownloadUrl,
  isApprovedNavigationUrl,
  normalizeServerUrl,
  parseDesktopConfigContent,
  resolveDesktopTargets,
  shouldClearDesktopTokenOnResponse,
} = require('./config');
const { createDesktopTokenStore } = require('./tokenStore');

test('desktop URL normalization enforces HTTPS for remote servers and allows local HTTP', () => {
  assert.equal(normalizeServerUrl('http://127.0.0.1:5000/'), 'http://127.0.0.1:5000');
  assert.equal(normalizeServerUrl('http://localhost:5173'), 'http://localhost:5173');
  assert.equal(normalizeServerUrl('https://app.prishaproduction.example/'), 'https://app.prishaproduction.example');
  assert.throws(() => normalizeServerUrl('http://remote.example.com'), /HTTPS/i);
  assert.throws(() => normalizeServerUrl('https://user:pass@remote.example.com'), /credentials/i);
  assert.throws(() => normalizeServerUrl('ftp://remote.example.com'), /http/i);
});

test('desktop target resolution supports single-origin and split frontend/API origins', () => {
  const legacy = resolveDesktopTargets({ serverUrl: 'https://single.example.com' }, {});
  assert.equal(legacy.appUrl, 'https://single.example.com');
  assert.equal(legacy.apiUrl, 'https://single.example.com');

  const split = resolveDesktopTargets(
    { appUrl: 'https://app.example.com', apiUrl: 'https://api.example.com' },
    {}
  );
  assert.equal(split.appUrl, 'https://app.example.com');
  assert.equal(split.apiUrl, 'https://api.example.com');

  const fromEnv = resolveDesktopTargets({}, {
    PRISHA_APP_URL: 'https://web.example.com',
    PRISHA_API_URL: 'https://backend.example.com',
  });
  assert.equal(fromEnv.appUrl, 'https://web.example.com');
  assert.equal(fromEnv.apiUrl, 'https://backend.example.com');
});

test('desktop health check validates split API health and frontend availability', async () => {
  const calls = [];
  const mockFetch = async url => {
    calls.push(url);
    if (url === 'https://api.example.com/api/system/health') {
      return new Response(JSON.stringify({ status: 'healthy', service: 'Prisha Production API' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === 'https://app.example.com') {
      return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const result = await checkServerHealth('https://app.example.com', 'https://api.example.com', mockFetch);
  assert.equal(result.ok, true);
  assert.equal(result.appUrl, 'https://app.example.com');
  assert.equal(result.apiUrl, 'https://api.example.com');
  assert.deepEqual(calls, ['https://api.example.com/api/system/health', 'https://app.example.com']);

  await assert.rejects(
    checkServerHealth('https://app.example.com', 'https://down.example.com', async () => new Response('{}', { status: 503 })),
    /MongoDB database is unavailable/i
  );

  await assert.rejects(
    checkServerHealth('https://bad-app.example.com', 'https://api.example.com', async url => {
      if (url.endsWith('/api/system/health')) {
        return new Response(JSON.stringify({ status: 'healthy', service: 'Prisha Production API' }), { status: 200 });
      }
      return new Response('Bad gateway', { status: 502 });
    }),
    /Frontend App URL responded with HTTP 502/i
  );
});

test('Electron main window preserves hardened security settings and restricts navigation/downloads', () => {
  const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const preloadSource = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
  assert.match(mainSource, /contextIsolation:\s*true/);
  assert.match(mainSource, /nodeIntegration:\s*false/);
  assert.match(mainSource, /sandbox:\s*true/);
  assert.match(mainSource, /allowRunningInsecureContent:\s*false/);
  assert.match(mainSource, /safeStorage/);
  assert.doesNotMatch(preloadSource, /getAuthToken/);
});

test('desktop enforces runtime config fallback, origin-scoped Bearer auth, download allowlisting, and 401 token expiry', () => {
  const fallbackCfg = parseDesktopConfigContent('{not-valid-json', {});
  assert.equal(fallbackCfg.appUrl, 'http://127.0.0.1:5000');
  assert.equal(fallbackCfg.apiUrl, 'http://127.0.0.1:5000');

  assert.equal(hasExplicitDesktopTarget(null, {}, { appUrl: '', apiUrl: '' }), false);
  assert.equal(
    hasExplicitDesktopTarget(null, {}, { appUrl: 'https://hosted.example.com', apiUrl: '' }),
    true
  );
  assert.equal(
    hasExplicitDesktopTarget(JSON.stringify({ appUrl: 'https://saved.example.com' }), {}, {}),
    true
  );
  const bundled = parseDesktopConfigContent(null, {}, {
    appUrl: 'https://hosted.example.com',
    apiUrl: 'https://api.example.com',
  });
  assert.equal(bundled.appUrl, 'https://hosted.example.com');
  assert.equal(bundled.apiUrl, 'https://api.example.com');

  const splitTargets = resolveDesktopTargets(
    { appUrl: 'https://app.prisha.example', apiUrl: 'https://api.prisha.example' },
    {}
  );
  assert.equal(isApprovedApiRequestUrl('https://api.prisha.example/api/orders', splitTargets), true);
  assert.equal(isApprovedApiRequestUrl('https://evil.example/api/orders', splitTargets), false);
  assert.equal(isApprovedApiRequestUrl('https://api.prisha.example/not-api', splitTargets), false);

  const authHeaders = applyDesktopAuthHeaders(
    'https://api.prisha.example/api/reports/all-orders/export',
    { Accept: 'application/json' },
    splitTargets,
    () => 'opaque-desktop-token'
  );
  assert.equal(authHeaders['X-Client-Type'], 'desktop-native');
  assert.equal(authHeaders['Authorization'], 'Bearer opaque-desktop-token');

  const unapprovedHeaders = applyDesktopAuthHeaders(
    'https://evil.example/api/orders',
    { Accept: 'application/json' },
    splitTargets,
    () => 'opaque-desktop-token'
  );
  assert.equal(unapprovedHeaders['Authorization'], undefined);
  assert.equal(unapprovedHeaders['X-Client-Type'], undefined);

  assert.equal(isApprovedDownloadUrl('blob:https://app.prisha.example/1234', splitTargets), true);
  assert.equal(isApprovedDownloadUrl('https://api.prisha.example/api/system/backup/json', splitTargets), true);
  assert.equal(isApprovedDownloadUrl('https://evil.example/api/system/backup/json', splitTargets), false);
  assert.equal(isApprovedNavigationUrl('https://app.prisha.example/orders', splitTargets, 'file:///C:/connect.html'), true);
  assert.equal(isApprovedNavigationUrl('file:///C:/connect.html', splitTargets, 'file:///C:/connect.html'), true);
  assert.equal(isApprovedNavigationUrl('https://evil.example/phish', splitTargets, 'file:///C:/connect.html'), false);

  assert.equal(shouldClearDesktopTokenOnResponse('https://api.prisha.example/api/orders', 401, splitTargets), true);
  assert.equal(shouldClearDesktopTokenOnResponse('https://api.prisha.example/api/auth/login', 401, splitTargets), false);
  assert.equal(shouldClearDesktopTokenOnResponse('https://api.prisha.example/api/auth/logout', 200, splitTargets), true);
});

test('preload exposes restricted non-readable IPC bridge without token getters', async () => {
  const exposed = {};
  const invokes = [];
  const syncs = [];
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        contextBridge: {
          exposeInMainWorld: (key, api) => { exposed[key] = api; },
        },
        ipcRenderer: {
          sendSync: (ch, ...args) => { syncs.push([ch, args]); return { appUrl: 'https://app.example.com', apiUrl: 'https://api.example.com' }; },
          invoke: async (ch, ...args) => { invokes.push([ch, args]); return { ok: true }; },
        },
      };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    const preloadPath = require.resolve('./preload.js');
    delete require.cache[preloadPath];
    require('./preload.js');
  } finally {
    Module._load = origLoad;
  }

  const bridge = exposed.prishaDesktop;
  assert.ok(bridge);
  assert.equal(bridge.isDesktopApp, true);
  assert.equal('getAuthToken' in bridge, false);
  const cfg = bridge.getConfigSync();
  assert.equal(cfg.apiUrl, 'https://api.example.com');
  await bridge.setAuthToken('desktop-secret-123');
  await bridge.clearAuthToken();
  await bridge.setServerUrl({ appUrl: 'https://app.example.com', apiUrl: 'https://api.example.com' });
  assert.deepEqual(syncs.map(s => s[0]), ['prisha:get-config-sync']);
  assert.deepEqual(invokes.map(i => i[0]), ['prisha:set-auth-token', 'prisha:clear-auth-token', 'prisha:set-server-url']);
});

test('tokenStore uses safeStorage encryption, refuses plaintext persistence when unavailable, and clears on demand', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prisha-token-test-'));
  const tokenFile = path.join(tmpDir, 'desktop-session.enc');
  try {
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: str => Buffer.from(`ENC:${str}`, 'utf8'),
      decryptString: buf => {
        const s = buf.toString('utf8');
        if (!s.startsWith('ENC:')) throw new Error('bad cipher');
        return s.slice(4);
      },
    };
    const store1 = createDesktopTokenStore({ fs, getTokenPath: () => tokenFile, safeStorage: fakeSafeStorage });
    assert.equal(store1.saveDesktopToken('opaque-token-abc'), true);
    assert.equal(fs.existsSync(tokenFile), true);
    assert.notEqual(fs.readFileSync(tokenFile, 'utf8'), 'opaque-token-abc');

    // Fresh store instance decrypts persisted encrypted token via safeStorage
    const store2 = createDesktopTokenStore({ fs, getTokenPath: () => tokenFile, safeStorage: fakeSafeStorage });
    assert.equal(store2.loadDesktopToken(), 'opaque-token-abc');
    store2.clearDesktopToken();
    assert.equal(store2.loadDesktopToken(), null);
    assert.equal(fs.existsSync(tokenFile), false);

    // When safeStorage encryption is unavailable, keeps in-memory only and NEVER writes plaintext file
    const noEncStore = createDesktopTokenStore({
      fs,
      getTokenPath: () => tokenFile,
      safeStorage: { isEncryptionAvailable: () => false },
    });
    assert.equal(noEncStore.saveDesktopToken('mem-only-token'), true);
    assert.equal(fs.existsSync(tokenFile), false);
    assert.equal(noEncStore.loadDesktopToken(), 'mem-only-token');
    noEncStore.clearDesktopToken();
    assert.equal(noEncStore.loadDesktopToken(), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
