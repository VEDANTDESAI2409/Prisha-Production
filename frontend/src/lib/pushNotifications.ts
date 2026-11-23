import { api } from './api';

const STORAGE_TOKEN_KEY = 'prisha_fcm_token';
const STORAGE_ENABLED_KEY = 'prisha_fcm_enabled';

function getFirebaseWebConfig() {
  return {
    apiKey: (import.meta.env.VITE_FIREBASE_API_KEY || '').trim(),
    authDomain: (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '').trim(),
    projectId: (import.meta.env.VITE_FIREBASE_PROJECT_ID || '').trim(),
    messagingSenderId: (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
    appId: (import.meta.env.VITE_FIREBASE_APP_ID || '').trim(),
    vapidKey: (import.meta.env.VITE_FIREBASE_VAPID_KEY || '').trim(),
  };
}

export function isFirebaseWebConfigured(): boolean {
  const cfg = getFirebaseWebConfig();
  return Boolean(cfg.apiKey && cfg.projectId && cfg.messagingSenderId && cfg.appId && cfg.vapidKey);
}

export interface WebPushState {
  supported: boolean;
  configured: boolean;
  permission: NotificationPermission | 'unsupported';
  registeredToken: string | null;
  enabled: boolean;
}

export function getWebPushState(): WebPushState {
  const supported =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;

  const permission: NotificationPermission | 'unsupported' = supported ? Notification.permission : 'unsupported';
  let registeredToken: string | null = null;
  let enabled = false;
  try {
    registeredToken = localStorage.getItem(STORAGE_TOKEN_KEY);
    enabled = localStorage.getItem(STORAGE_ENABLED_KEY) === '1' && Boolean(registeredToken);
  } catch {
    // ignore storage access issues
  }

  return {
    supported,
    configured: isFirebaseWebConfigured(),
    permission,
    registeredToken,
    enabled,
  };
}

function detectPlatform(): string {
  if (typeof navigator === 'undefined') return 'web';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('electron')) return 'desktop-electron';
  if (/android|iphone|ipad|ipod/.test(ua)) return 'mobile-pwa';
  return 'web-browser';
}

function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  if ((window as any).prishaDesktop?.isDesktopApp) return 'Prisha Desktop App';
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'Android Browser / PWA';
  if (/iPhone|iPad/i.test(ua)) return 'iOS Safari / PWA';
  if (/Edg\//i.test(ua)) return 'Microsoft Edge';
  if (/Chrome\//i.test(ua)) return 'Google Chrome';
  if (/Firefox\//i.test(ua)) return 'Mozilla Firefox';
  return 'Web Browser';
}

async function getFirebaseMessagingInstance() {
  const cfg = getFirebaseWebConfig();
  const [{ initializeApp, getApps }, { getMessaging, isSupported }] = await Promise.all([
    import('firebase/app'),
    import('firebase/messaging'),
  ]);

  const messagingSupported = await isSupported();
  if (!messagingSupported) {
    return null;
  }

  const app = getApps().length > 0
    ? getApps()[0]
    : initializeApp({
        apiKey: cfg.apiKey,
        authDomain: cfg.authDomain || `${cfg.projectId}.firebaseapp.com`,
        projectId: cfg.projectId,
        messagingSenderId: cfg.messagingSenderId,
        appId: cfg.appId,
      });

  return { messaging: getMessaging(app), vapidKey: cfg.vapidKey };
}

async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing) return existing;
  return navigator.serviceWorker.register('/sw.js');
}

export async function enableWebPush(): Promise<{
  ok: boolean;
  status: 'registered' | 'unsupported' | 'unconfigured' | 'denied' | 'error';
  message: string;
}> {
  const state = getWebPushState();
  if (!state.supported) {
    return {
      ok: false,
      status: 'unsupported',
      message: 'This browser or environment does not support Web Push notifications.',
    };
  }
  if (!state.configured) {
    return {
      ok: false,
      status: 'unconfigured',
      message:
        'Frontend Firebase Web Push keys (VITE_FIREBASE_API_KEY, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_MESSAGING_SENDER_ID, VITE_FIREBASE_APP_ID, VITE_FIREBASE_VAPID_KEY) are not configured in this build.',
    };
  }
  if (Notification.permission === 'denied') {
    return {
      ok: false,
      status: 'denied',
      message: 'Browser notification permission is blocked. Allow notifications for this site in your browser settings.',
    };
  }

  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      ok: false,
      status: 'denied',
      message: 'Notification permission was not granted.',
    };
  }

  try {
    const instance = await getFirebaseMessagingInstance();
    if (!instance) {
      return {
        ok: false,
        status: 'unsupported',
        message: 'Firebase Messaging is not supported in this browser context (HTTPS or localhost required).',
      };
    }

    const { getToken } = await import('firebase/messaging');
    const registration = await getServiceWorkerRegistration();
    const token = await getToken(instance.messaging, {
      vapidKey: instance.vapidKey,
      serviceWorkerRegistration: registration,
    });

    if (!token) {
      return {
        ok: false,
        status: 'error',
        message: 'Unable to obtain an FCM registration token from the browser.',
      };
    }

    const res = await api.post('/api/notifications/fcm-token', {
      token,
      deviceLabel: detectDeviceLabel(),
      platform: detectPlatform(),
    });

    try {
      localStorage.setItem(STORAGE_TOKEN_KEY, token);
      localStorage.setItem(STORAGE_ENABLED_KEY, '1');
    } catch {
      // ignore storage errors
    }

    return {
      ok: true,
      status: 'registered',
      message: res.message || 'Browser push notifications enabled for this device.',
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 'error',
      message: err?.message || 'Failed to register push notification token.',
    };
  }
}

export async function syncRegisteredPushTokenIfGranted(): Promise<void> {
  const state = getWebPushState();
  if (!state.supported || !state.configured || state.permission !== 'granted') return;
  try {
    if (localStorage.getItem(STORAGE_ENABLED_KEY) !== '1') return;
    const instance = await getFirebaseMessagingInstance();
    if (!instance) return;
    const { getToken } = await import('firebase/messaging');
    const registration = await getServiceWorkerRegistration();
    const token = await getToken(instance.messaging, {
      vapidKey: instance.vapidKey,
      serviceWorkerRegistration: registration,
    });
    if (!token) return;

    const prevToken = localStorage.getItem(STORAGE_TOKEN_KEY);
    if (prevToken && prevToken !== token) {
      await api.delete(`/api/notifications/fcm-token?token=${encodeURIComponent(prevToken)}`).catch(() => {});
    }
    if (prevToken !== token) {
      await api.post('/api/notifications/fcm-token', {
        token,
        deviceLabel: detectDeviceLabel(),
        platform: detectPlatform(),
      });
      localStorage.setItem(STORAGE_TOKEN_KEY, token);
    }
  } catch {
    // Do not interrupt app startup if token refresh fails offline
  }
}

export async function attachForegroundPushListener(
  onPayload: (title: string, body: string) => void
): Promise<() => void> {
  const state = getWebPushState();
  if (!state.supported || !state.configured || state.permission !== 'granted') {
    return () => {};
  }
  try {
    const instance = await getFirebaseMessagingInstance();
    if (!instance) return () => {};
    const { onMessage } = await import('firebase/messaging');
    return onMessage(instance.messaging, payload => {
      const title = payload.notification?.title || payload.data?.title || 'Prisha Production';
      const body = payload.notification?.body || payload.data?.body || '';
      onPayload(title, body);
    });
  } catch {
    return () => {};
  }
}

export async function unregisterWebPush(opts: { disablePreference?: boolean } = {}): Promise<void> {
  let token: string | null = null;
  try {
    token = localStorage.getItem(STORAGE_TOKEN_KEY);
  } catch {
    token = null;
  }

  if (token) {
    await api.delete(`/api/notifications/fcm-token?token=${encodeURIComponent(token)}`).catch(() => {});
  }

  if (opts.disablePreference && isFirebaseWebConfigured()) {
    try {
      const instance = await getFirebaseMessagingInstance();
      if (instance) {
        const { deleteToken } = await import('firebase/messaging');
        await deleteToken(instance.messaging);
      }
    } catch {
      // ignore if browser offline
    }
  }

  try {
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    if (opts.disablePreference) {
      localStorage.removeItem(STORAGE_ENABLED_KEY);
    }
  } catch {
    // ignore storage errors
  }
}
