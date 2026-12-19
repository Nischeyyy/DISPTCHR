import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const BASE = process.env.EXPO_PUBLIC_BACKEND_URL || '';
const TOKEN_KEY = 'skyhawk_auth_token';
const REFRESH_TOKEN_KEY = 'skyhawk_refresh_token';
const PENDING_LOGOUT_KEY = 'disptchr.pendingLogout';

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

async function readValue(key: string) {
  return Platform.OS === 'web' ? localStorage.getItem(key) : SecureStore.getItemAsync(key);
}

async function writeValue(key: string, value: string | null) {
  if (Platform.OS === 'web') {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } else if (value) await SecureStore.setItemAsync(key, value);
  else await SecureStore.deleteItemAsync(key);
}

type SessionSecrets = { refreshToken: string | null; logoutTicket?: string };
async function sessionSecrets(): Promise<SessionSecrets> {
  const stored = await readValue(REFRESH_TOKEN_KEY);
  // A pre-upgrade session has only a raw refresh token.
  return stored?.startsWith('{') ? JSON.parse(stored) : { refreshToken: stored };
}

let generation = 0;
let sessionWrite = Promise.resolve();

function persistSession(accessToken: string | null, refreshToken: string | null, logoutTicket?: string) {
  const write = sessionWrite.then(async () => {
    const stored = refreshToken && logoutTicket ? JSON.stringify({ refreshToken, logoutTicket }) : refreshToken;
    await writeValue(REFRESH_TOKEN_KEY, stored);
    await writeValue(TOKEN_KEY, accessToken);
  });
  sessionWrite = write.catch(() => undefined);
  return write;
}

export function setSession(accessToken: string | null, refreshToken: string | null, logoutTicket?: string) {
  generation++;
  refreshPromise = null;
  return persistSession(accessToken, refreshToken, logoutTicket);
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
    const { refreshToken } = await sessionSecrets();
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
    await persistSession(data.access_token, data.refresh_token, data.logout_ticket);
    requireCurrent(expected);
    return true;
  })();
  refreshPromise = pending;
  try { return await pending; } finally {
    if (refreshPromise === pending) refreshPromise = null;
  }
}

// Serialize only local ticket changes. A slow connection must never hold up
// credential removal, or overwrite a second logout on a shared phone.
let ticketWrite = Promise.resolve();
function editTickets(change: (tickets: string[]) => string[]) {
  const pending = ticketWrite.then(async () => {
    const stored = await readValue(PENDING_LOGOUT_KEY);
    const next = change(stored ? JSON.parse(stored) : []);
    await writeValue(PENDING_LOGOUT_KEY, next.length ? JSON.stringify(next) : null);
  });
  ticketWrite = pending.catch(() => undefined);
  return pending;
}

async function postLogout(body: { logout_ticket: string } | { refresh_token: string }) {
  try {
    const response = await request(`${BASE}/api/auth/logout-native`, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, 5000);
    return response.status === 204;
  } catch { return false; }
}

let draining: Promise<void> | null = null;
export function retryPendingLogouts() {
  if (draining) return draining;
  draining = (async () => {
    await ticketWrite;
    const pending: string[] = JSON.parse(await readValue(PENDING_LOGOUT_KEY) ?? '[]');
    for (const ticket of pending) {
      if (!await postLogout({ logout_ticket: ticket })) break;
      await editTickets(tickets => tickets.filter(value => value !== ticket));
    }
  })().catch(() => {
    // Secure storage can be unavailable while locked. Retry when active.
  }).finally(() => { draining = null; });
  return draining;
}

export async function revokeSession() {
  const expected = ++generation;
  refreshPromise = null;
  await sessionWrite;
  const { refreshToken, logoutTicket } = await sessionSecrets();
  if (expected !== generation) return;
  const queued = logoutTicket && editTickets(tickets => [...new Set([...tickets, logoutTicket])])
    .then(() => true, () => false);
  await persistSession(null, null);
  if (logoutTicket) {
    if (await queued) void retryPendingLogouts();
    else void postLogout({ logout_ticket: logoutTicket });
  } else if (refreshToken) {
    // Never persist a login credential for offline retries.
    await postLogout({ refresh_token: refreshToken });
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
