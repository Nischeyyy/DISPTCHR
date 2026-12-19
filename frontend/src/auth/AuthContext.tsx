import React, { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import { AppState } from 'react-native';
import { api, setSession, getToken, revokeSession, retryPendingLogouts, setUnauthorizedHandler } from '../api/client';
import { stopDutyLocationTracking } from '../background/locationTracking';

type User = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  employee_number?: string;
  licence_number?: string;
  licence_expiry?: string;
  photo_url?: string;
  onboarding_complete?: boolean;
  employment_status?: string;
  certifications?: string[];
  emergency_contact?: any;
  phone?: string;
};

type AuthCtx = {
  user: User | null;
  loading: boolean;
  /** True when the server rejected a previously-valid token (e.g. secret rotated). */
  sessionExpired: boolean;
  clearSessionExpired: () => void;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
};

const Ctx = createContext<AuthCtx | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  // Only show "session expired" if the user was confirmed authenticated this session
  const wasAuthenticated = useRef(false);

  // Retry even while signed out. An offline guard may stay on the sign-in
  // screen after service returns, or hand the phone straight to a colleague.
  useEffect(() => {
    const retry = () => { void retryPendingLogouts(); };
    retry();
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') retry();
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') retry();
    }, 60_000);
    return () => { foreground.remove(); clearInterval(timer); };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const token = await getToken();
      if (!token) {
        await stopDutyLocationTracking().catch(() => undefined);
        setUser(null);
        return;
      }
      const u = await api<User>('/auth/me', { skipUnauthorizedHandler: true });
      setUser(u);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'SESSION_EXPIRED') return;
      await setSession(null, null);
      await stopDutyLocationTracking().catch(() => undefined);
      setUser(null);
    }
  }, []);

  // Track when the user has been confirmed as logged in this session
  useEffect(() => {
    if (user !== null) wasAuthenticated.current = true;
  }, [user]);

  // Register the global 401 handler so any screen's api() call can clear the session.
  // Only show "session expired" if the user was actually authenticated — not on bootstrap 401s.
  useEffect(() => {
    setUnauthorizedHandler(async () => {
      await setSession(null, null);
      setUser(null);
      if (wasAuthenticated.current) setSessionExpired(true);
      wasAuthenticated.current = false;
      await stopDutyLocationTracking().catch(() => undefined);
    });
  }, []);

  useEffect(() => {
    (async () => {
      await refresh();
      setLoading(false);
    })();
  }, [refresh]);

  const login = async (email: string, password: string) => {
    const r = await api<{ access_token: string; refresh_token?: string; logout_ticket?: string; user: User }>('/auth/login', {
      method: 'POST',
      body: { email, password },
      auth: false,
    });
    void retryPendingLogouts();
    await setSession(r.access_token, r.refresh_token || null, r.logout_ticket);
    if (r.user.role === 'admin') {
      await setSession(null, null);
      throw new Error('Manager accounts sign in through the Manager Portal.');
    }
    setUser(r.user);
    setSessionExpired(false);
  };

  const logout = async () => {
    await stopDutyLocationTracking().catch(() => undefined);
    await revokeSession();
    setUser(null);
  };

  const clearSessionExpired = useCallback(() => setSessionExpired(false), []);

  return (
    <Ctx.Provider
      value={{ user, loading, sessionExpired, clearSessionExpired, login, logout, refresh }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth must be used within AuthProvider');
  return c;
}
