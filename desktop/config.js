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

function resolveDesktopTargets(rawConfig = {}, env = process.env) {
  const defaultApp = normalizeServerUrl(env.PRISHA_APP_URL || 'http://127.0.0.1:5000');
  const rawApp = rawConfig.appUrl || rawConfig.serverUrl || defaultApp;
  const appUrl = normalizeServerUrl(rawApp);

  const rawApi = rawConfig.apiUrl || env.PRISHA_API_URL || '';
  const apiUrl = rawApi && String(rawApi).trim() ? normalizeServerUrl(rawApi) : appUrl;

  return { appUrl, apiUrl, serverUrl: appUrl };
}

async function checkServerHealth(appUrlInput, apiUrlInput, fetchImpl = fetch) {
  const targets = resolveDesktopTargets({ appUrl: appUrlInput, apiUrl: apiUrlInput });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetchImpl(`${targets.apiUrl}/api/system/health`, { signal: controller.signal });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }

    if (res.status === 503) {
      throw new Error('Backend API responded, but MongoDB database is unavailable (HTTP 503). Check your Backend API URL and database status.');
    }
    if (!res.ok) {
      throw new Error(`Backend API responded with HTTP ${res.status}. If frontend and backend are hosted separately, provide the Backend API URL.`);
    }
    if (!json || typeof json.service !== 'string' || !json.service.includes('Prisha Production')) {
      throw new Error('API endpoint did not return valid Prisha Production health metadata. Check your Backend API URL.');
    }

    if (targets.appUrl !== targets.apiUrl) {
      const appRes = await fetchImpl(targets.appUrl, { signal: controller.signal });
      if (!appRes.ok) {
        throw new Error(`Frontend App URL responded with HTTP ${appRes.status}.`);
      }
    }

    return { ok: true, appUrl: targets.appUrl, apiUrl: targets.apiUrl, serverUrl: targets.appUrl, health: json };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Connection timed out while checking server health.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

function isApprovedRequestUrl(url, targets) {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const appOrigin = new URL(targets.appUrl).origin;
    const apiOrigin = new URL(targets.apiUrl).origin;
    return parsed.origin === appOrigin || parsed.origin === apiOrigin;
  } catch {
    return false;
  }
}

function isApprovedApiRequestUrl(url, targets) {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const apiOrigin = new URL(targets.apiUrl).origin;
    return parsed.origin === apiOrigin && parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

function isApprovedDownloadUrl(url, targets) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'blob:') {
      const inner = new URL(parsed.pathname);
      const appOrigin = new URL(targets.appUrl).origin;
      const apiOrigin = new URL(targets.apiUrl).origin;
      return inner.origin === appOrigin || inner.origin === apiOrigin;
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const appOrigin = new URL(targets.appUrl).origin;
    const apiOrigin = new URL(targets.apiUrl).origin;
    return (parsed.origin === appOrigin || parsed.origin === apiOrigin) && parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

function isApprovedNavigationUrl(url, targets, connectFileUrl) {
  try {
    if (connectFileUrl && url === connectFileUrl) return true;
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const appOrigin = new URL(targets.appUrl).origin;
    return parsed.origin === appOrigin;
  } catch {
    return false;
  }
}

function parseDesktopConfigContent(rawJson, env = process.env, bundledDefaults = {}) {
  try {
    const parsed = rawJson ? JSON.parse(rawJson) : {};
    const merged = {
      appUrl: parsed.appUrl || parsed.serverUrl || bundledDefaults.appUrl || '',
      apiUrl: parsed.apiUrl || bundledDefaults.apiUrl || '',
    };
    return resolveDesktopTargets(merged, env);
  } catch {
    return resolveDesktopTargets(bundledDefaults, env);
  }
}

function hasExplicitDesktopTarget(rawJson, env = process.env, bundledDefaults = {}) {
  const fromEnv = Boolean((env.PRISHA_APP_URL || '').trim() || (env.PRISHA_API_URL || '').trim());
  const fromBundled = Boolean((bundledDefaults.appUrl || '').trim());
  let fromSaved = false;
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      fromSaved = Boolean((parsed.appUrl || parsed.serverUrl || '').trim());
    } catch {
      fromSaved = false;
    }
  }
  return fromEnv || fromBundled || fromSaved;
}

function applyDesktopAuthHeaders(url, existingHeaders, targets, getToken) {
  const nextHeaders = { ...(existingHeaders || {}) };
  if (isApprovedApiRequestUrl(url, targets)) {
    nextHeaders['X-Client-Type'] = 'desktop-native';
    const token = typeof getToken === 'function' ? getToken() : null;
    if (token && !nextHeaders['Authorization'] && !nextHeaders['authorization']) {
      nextHeaders['Authorization'] = `Bearer ${token}`;
    }
  }
  return nextHeaders;
}

function shouldClearDesktopTokenOnResponse(url, statusCode, targets) {
  if (!isApprovedApiRequestUrl(url, targets)) return false;
  try {
    const parsed = new URL(url);
    if (statusCode === 401 && !parsed.pathname.startsWith('/api/auth/')) {
      return true;
    }
    if (parsed.pathname === '/api/auth/logout' && statusCode >= 200 && statusCode < 300) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

module.exports = {
  normalizeServerUrl,
  resolveDesktopTargets,
  parseDesktopConfigContent,
  hasExplicitDesktopTarget,
  checkServerHealth,
  isApprovedRequestUrl,
  isApprovedApiRequestUrl,
  isApprovedDownloadUrl,
  isApprovedNavigationUrl,
  applyDesktopAuthHeaders,
  shouldClearDesktopTokenOnResponse,
};
