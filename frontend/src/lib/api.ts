export interface DesktopBridge {
  isDesktopApp?: boolean;
  platform?: string;
  getConfigSync?: () => { appUrl?: string; apiUrl?: string; serverUrl?: string } | null;
  getConfig?: () => Promise<{ appUrl?: string; apiUrl?: string; serverUrl?: string } | null>;
  setAuthToken?: (token: string) => Promise<{ saved: boolean }>;
  clearAuthToken?: () => Promise<{ ok: boolean }>;
}

declare global {
  interface Window {
    prishaDesktop?: DesktopBridge;
  }
}

export class ApiError extends Error {
  status: number;
  data: any;
  constructor(message: string, status: number, data?: any) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

let unauthorizedHandler: (() => void) | null = null;
let runtimeApiBaseOverride: string | null = null;

export function normalizeApiBaseUrl(rawValue?: string | null): string {
  const trimmed = String(rawValue || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/api$/i, '');
    return `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`;
  } catch {
    return '';
  }
}

export function setRuntimeApiBaseUrl(rawValue?: string | null): void {
  const normalized = normalizeApiBaseUrl(rawValue);
  runtimeApiBaseOverride = normalized || null;
}

function getDesktopBridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.prishaDesktop;
}

export function getApiBaseUrl(): string {
  if (runtimeApiBaseOverride) return runtimeApiBaseOverride;
  const bridge = getDesktopBridge();
  if (bridge?.getConfigSync) {
    try {
      const cfg = bridge.getConfigSync();
      const desktopApi = normalizeApiBaseUrl(cfg?.apiUrl || cfg?.serverUrl);
      if (desktopApi) return desktopApi;
    } catch {
      // fall through to env
    }
  }
  const viteEnvUrl = typeof import.meta !== 'undefined' ? (import.meta as any).env?.VITE_API_BASE_URL : undefined;
  return normalizeApiBaseUrl(viteEnvUrl);
}

export async function syncDesktopRuntimeConfig(): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge?.getConfig) return;
  try {
    const cfg = await bridge.getConfig();
    if (cfg?.apiUrl || cfg?.serverUrl) {
      setRuntimeApiBaseUrl(cfg.apiUrl || cfg.serverUrl);
    }
  } catch {
    // ignore IPC errors outside Electron
  }
}

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) return normalizedPath;
  return `${baseUrl}${normalizedPath}`;
}

export function setUnauthorizedHandler(fn: () => void) {
  unauthorizedHandler = fn;
}

function buildDesktopHeaders(extraHeaders?: Record<string, string>): Record<string, string> {
  const bridge = getDesktopBridge();
  const base: Record<string, string> = {};
  if (bridge?.isDesktopApp) {
    base['X-Client-Type'] = 'desktop-native';
  }
  return {
    ...base,
    ...(extraHeaders || {}),
  };
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit & { params?: Record<string, string | number | boolean | undefined | null> } = {}
): Promise<T> {
  let url = apiUrl(path);
  if (options.params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(options.params)) {
      if (v !== undefined && v !== null && v !== '') {
        qs.set(k, String(v));
      }
    }
    const s = qs.toString();
    if (s) url += (url.includes('?') ? '&' : '?') + s;
  }

  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...buildDesktopHeaders(options.headers as Record<string, string> | undefined),
  };

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  const bridge = getDesktopBridge();
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      void bridge?.clearAuthToken?.();
      if (unauthorizedHandler) unauthorizedHandler();
    }
    const msg =
      (data && (data.error || data.message)) ||
      (res.status === 401 ? 'Session expired. Please sign in.' : `Request failed (${res.status})`);
    throw new ApiError(msg, res.status, data);
  }

  if (data && typeof data === 'object' && typeof data.token === 'string') {
    const rawToken = data.token;
    delete data.token;
    if (bridge?.setAuthToken && (path === '/api/auth/login' || path === '/api/auth/setup')) {
      await bridge.setAuthToken(rawToken).catch(() => {});
    }
  }
  if (path === '/api/auth/logout') {
    await bridge?.clearAuthToken?.().catch(() => {});
  }

  return data as T;
}

export function extractFilenameFromDisposition(dispositionHeader: string | null | undefined, fallback = 'download'): string {
  const safeFallback = String(fallback || 'download').split(/[\\/]/).pop()?.trim() || 'download';
  if (!dispositionHeader) return safeFallback;

  const utf8Match = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/i.exec(dispositionHeader);
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
      const clean = decoded.split(/[\\/]/).pop()?.replace(/[\x00-\x1f\x7f"\\/;]/g, '_').trim();
      if (clean) return clean;
    } catch {
      // fall through to standard filename=
    }
  }

  const match = /filename\s*=\s*"?([^";\r\n]+)"?/i.exec(dispositionHeader);
  if (match?.[1]) {
    const clean = match[1].split(/[\\/]/).pop()?.replace(/[\x00-\x1f\x7f"\\/;]/g, '_').trim();
    if (clean) return clean;
  }
  return safeFallback;
}

export interface DownloadDependencies {
  fetchFn?: typeof fetch;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
  triggerDownload?: (objectUrl: string, filename: string) => void;
}

export async function downloadFile(
  path: string,
  fallbackFilename = 'download',
  deps: DownloadDependencies = {}
): Promise<{ filename: string; contentType: string; size: number }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const headers = buildDesktopHeaders();
  const res = await fetchFn(apiUrl(path), {
    method: 'GET',
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let data: any = null;
    try {
      const text = await res.text();
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      void getDesktopBridge()?.clearAuthToken?.();
      if (unauthorizedHandler) unauthorizedHandler();
    }
    const msg =
      (data && (data.error || data.message)) ||
      (res.status === 401 ? 'Session expired. Please sign in.' : `Download failed (${res.status})`);
    throw new ApiError(msg, res.status, data);
  }

  const blob = await res.blob();
  const filename = extractFilenameFromDisposition(res.headers.get('content-disposition'), fallbackFilename);
  const createUrl = deps.createObjectUrl ?? URL.createObjectURL.bind(URL);
  const revokeUrl = deps.revokeObjectUrl ?? URL.revokeObjectURL.bind(URL);
  const objectUrl = createUrl(blob);

  try {
    if (deps.triggerDownload) {
      deps.triggerDownload(objectUrl, filename);
    } else if (typeof document !== 'undefined') {
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
    }
  } finally {
    setTimeout(() => {
      try {
        revokeUrl(objectUrl);
      } catch {
        // ignore double-revoke
      }
    }, 1000);
  }

  return {
    filename,
    contentType: blob.type || res.headers.get('content-type') || 'application/octet-stream',
    size: blob.size,
  };
}

export const api = {
  get: <T = any>(path: string, params?: Record<string, any>) =>
    apiRequest<T>(path, { method: 'GET', params }),
  post: <T = any>(path: string, body?: any) =>
    apiRequest<T>(path, { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body ?? {}) }),
  put: <T = any>(path: string, body?: any) =>
    apiRequest<T>(path, { method: 'PUT', body: body instanceof FormData ? body : JSON.stringify(body ?? {}) }),
  patch: <T = any>(path: string, body?: any) =>
    apiRequest<T>(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) }),
  delete: <T = any>(path: string) =>
    apiRequest<T>(path, { method: 'DELETE' }),
  del: <T = any>(path: string) =>
    apiRequest<T>(path, { method: 'DELETE' }),
};
