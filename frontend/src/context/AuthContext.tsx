import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, setUnauthorizedHandler, syncDesktopRuntimeConfig } from '../lib/api';
import { syncRegisteredPushTokenIfGranted, unregisterWebPush } from '../lib/pushNotifications';

export interface AdminUser {
  id: string;
  name: string;
  username: string;
  email: string;
  role: string;
}

interface AuthState {
  loading: boolean;
  setupRequired: boolean;
  authenticated: boolean;
  admin: AdminUser | null;
  businessName: string;
  tagline: string;
  logoDataUrl: string | null;
  smtpConfigured: boolean;
  fcmConfigured: boolean;
}

interface AuthContextValue extends AuthState {
  refreshStatus: () => Promise<void>;
  logout: () => Promise<void>;
  installPromptAvailable: boolean;
  triggerInstallPrompt: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    loading: true,
    setupRequired: false,
    authenticated: false,
    admin: null,
    businessName: 'Prisha Production',
    tagline: 'One Business. One Account. Every Device.',
    logoDataUrl: null,
    smtpConfigured: false,
    fcmConfigured: false,
  });

  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);

  const refreshStatus = useCallback(async () => {
    try {
      await syncDesktopRuntimeConfig();
      const data = await api.get('/api/auth/status');
      setState({
        loading: false,
        setupRequired: Boolean(data.setupRequired),
        authenticated: Boolean(data.authenticated),
        admin: data.admin || null,
        businessName: data.businessName || 'Prisha Production',
        tagline: data.tagline || 'One Business. One Account. Every Device.',
        logoDataUrl: data.logoDataUrl || null,
        smtpConfigured: Boolean(data.smtpConfigured),
        fcmConfigured: Boolean(data.fcmConfigured),
      });
    } catch {
      setState(prev => ({ ...prev, loading: false, authenticated: false, admin: null }));
    }
  }, []);

  useEffect(() => {
    refreshStatus();
    setUnauthorizedHandler(() => {
      setState(prev => ({ ...prev, authenticated: false, admin: null }));
    });
  }, [refreshStatus]);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  useEffect(() => {
    if (state.authenticated) {
      syncRegisteredPushTokenIfGranted();
    }
  }, [state.authenticated]);

  const logout = useCallback(async () => {
    try {
      await unregisterWebPush();
      await api.post('/api/auth/logout');
    } finally {
      setState(prev => ({ ...prev, authenticated: false, admin: null }));
    }
  }, []);

  const triggerInstallPrompt = useCallback(async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    setDeferredPrompt(null);
  }, [deferredPrompt]);

  return (
    <AuthContext.Provider
      value={{
        ...state,
        refreshStatus,
        logout,
        installPromptAvailable: Boolean(deferredPrompt),
        triggerInstallPrompt,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
