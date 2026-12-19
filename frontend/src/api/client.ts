import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const BASE = process.env.EXPO_PUBLIC_BACKEND_URL || '';
const TOKEN_KEY = 'skyhawk_auth_token';
const REFRESH_TOKEN_KEY = 'skyhawk_refresh_token';

/**
 * Module-level callback fired when any authenticated request receives a 401.
 * AuthProvider sets this to clear the session and show a "session expired" message.
 */
let _onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(cb: () => void) {
  _onUnauthorized = cb;
}

async function getStoredToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  }
  return await SecureStore.getItemAsync(TOKEN_KEY);
}

async function getStoredRefreshToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    try { return localStorage.getItem(REFRESH_TOKEN_KEY); } catch { return null; }
  }
  return await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);
}

export async function setToken(token: string | null) {
  if (Platform.OS === 'web') {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
    return;
  }
  if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}

let generation = 0;
let sessionWrite = Promise.resolve();

function persistSession(accessToken: string | null, refreshToken: string | null) {
  const write = sessionWrite.then(async () => {
    await setToken(accessToken);
    if (Platform.OS === 'web') {
      if (refreshToken) localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
      else localStorage.removeItem(REFRESH_TOKEN_KEY);
    } else if (refreshToken) {
      await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, refreshToken);
    } else {
      await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY);
    }
  });
  sessionWrite = write.catch(() => undefined);
  return write;
}

export function setSession(accessToken: string | null, refreshToken: string | null) {
  generation++;
  refreshPromise = null;
  return persistSession(accessToken, refreshToken);
}

function requireCurrent(expected: number) {
  if (generation !== expected) throw new Error('SESSION_CHANGED');
}

async function request(url: string, init: RequestInit, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

let refreshPromise: Promise<boolean> | null = null;
async function refreshAccessToken(expected: number, rejected: string | null): Promise<boolean> {
  requireCurrent(expected);
  if (refreshPromise) return refreshPromise;
  const pending = (async () => {
    await sessionWrite;
    const current = await getStoredToken();
    const refreshToken = await getStoredRefreshToken();
    requireCurrent(expected);
    if (current && current !== rejected) return true;
    if (!refreshToken) return false;
    const response = await request(`${BASE}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    requireCurrent(expected);
    if (response.status === 401 || response.status === 403) return false;
    if (!response.ok) throw new Error('Unable to refresh session. Try again later.');
    const data = await response.json();
    requireCurrent(expected);
    if (!data.access_token || !data.refresh_token) throw new Error('Invalid session response');
    await persistSession(data.access_token, data.refresh_token);
    requireCurrent(expected);
    return true;
  })();
  refreshPromise = pending;
  try { return await pending; } finally {
    if (refreshPromise === pending) refreshPromise = null;
  }
}

export async function revokeSession() {
  const expected = ++generation;
  refreshPromise = null;
  await sessionWrite;
  const refreshToken = await getStoredRefreshToken();
  if (expected !== generation) return;
  await persistSession(null, null);
  if (refreshToken) {
    try {
      await request(`${BASE}/api/auth/logout-native`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      }, 5000);
    } catch { /* Local sign-out must still succeed while offline. */ }
  }
}

export async function getToken() {
  await sessionWrite;
  return await getStoredToken();
}

/** Exchange a protected file path for a five-minute, file-scoped download URL. */
export async function getProtectedFileUrl(path: string): Promise<string> {
  let normalized = path.replace(/^\/api/, '');
  normalized = normalized.replace(/^\/uploads\//, '/files/');
  const result = await api<{ url: string }>(`${normalized}/access`);
  return `${BASE}${result.url}`;
}

/**
 * Upload a file via multipart/form-data (e.g. to POST /uploads).
 * `file` is a React Native picker asset shape: { uri, name?, type? }.
 */
export async function apiUpload<T = any>(
  path: string,
  file: { uri: string; name?: string; type?: string }
): Promise<T> {
  const expected = generation;
  const form = new FormData();
  const name = file.name || 'upload.jpg';
  if (Platform.OS === 'web') {
    // Browser FormData would serialize a native picker object as "[object Object]".
    if (!/^(blob:|data:)/i.test(file.uri)) throw new Error('Choose a file from this device.');
    const asset = await fetch(file.uri);
    if (!asset.ok) throw new Error('Could not read the selected file.');
    const blob = await asset.blob();
    requireCurrent(expected);
    form.append('file', blob, name);
  } else {
    form.append('file', { uri: file.uri, name, type: file.type || 'image/jpeg' } as any);
  }

  const send = async () => {
    const token = await getToken();
    requireCurrent(expected);
    const response = await request(`${BASE}/api${path}`, {
      method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : undefined, body: form,
    }, 90000);
    requireCurrent(expected);
    return { response, token };
  };
  const first = await send();
  let res = first.response;
  if (res.status === 401 && await refreshAccessToken(expected, first.token)) res = (await send()).response;
  if (res.status === 401) {
    requireCurrent(expected);
    _onUnauthorized?.();
    throw new Error('SESSION_EXPIRED');
  }

  const text = await res.text();
  requireCurrent(expected);
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || `Upload failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

/** Status codes worth retrying on (GET only, to avoid duplicate side-effects). */
const RETRYABLE_STATUS = new Set([408, 502, 503, 504]);
const MAX_RETRIES = 3;

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export async function api<T = any>(
  path: string,
  opts: { method?: string; timeoutMs?: number; body?: any; auth?: boolean; skipUnauthorizedHandler?: boolean } = {}
): Promise<T> {
  const { method = 'GET', body, auth = true, skipUnauthorizedHandler = false } = opts;

  const expected = generation;
  let refreshed = false;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = auth ? await getToken() : null;
    if (auth) {
      requireCurrent(expected);
      if (token) headers.Authorization = `Bearer ${token}`;
    }

    let res: Response;
    try {
      res = await request(`${BASE}/api${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      }, opts.timeoutMs);
    } catch {
      // Network-level failure (offline, DNS, timeout)
      const isLastAttempt = attempt >= MAX_RETRIES - 1;
      if (method !== 'GET' || isLastAttempt) {
        throw new Error('Network error — check your connection and try again.');
      }
      await sleep(Math.min(500 * 2 ** attempt, 4000));
      continue;
    }

    requireCurrent(expected);
    if (res.status === 401 && auth) {
      if (!refreshed && await refreshAccessToken(expected, token)) {
        refreshed = true;
        attempt -= 1;
        continue;
      }
      if (!skipUnauthorizedHandler) _onUnauthorized?.();
      throw new Error('SESSION_EXPIRED');
    }

    // Retry transient server errors on safe (read-only) requests only.
    if (RETRYABLE_STATUS.has(res.status) && method === 'GET' && attempt < MAX_RETRIES - 1) {
      await sleep(Math.min(500 * 2 ** attempt, 4000));
      continue;
    }

    const text = await res.text();
    requireCurrent(expected);
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }

    if (!res.ok) {
      const msg = (data && (data.detail || data.message)) || `Request failed (${res.status})`;
      throw Object.assign(new Error(msg), { status: res.status });
    }

    return data as T;
  }

  throw new Error('Request failed after retries');
}
