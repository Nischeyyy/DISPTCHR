import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from './client.js';

const replace = vi.fn();
beforeEach(() => {
  vi.stubGlobal('window', { location: { replace } });
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('revoked sessions interrupt the caller and return to the portal login', async () => {
  fetch.mockResolvedValue(Response.json({ detail: 'disabled' }, { status: 401 }));
  await expect(api.me()).rejects.toThrow('expired');
  expect(replace).toHaveBeenCalledWith('/manager/');
});

test('login failures stay on the sign-in form', async () => {
  fetch.mockResolvedValue(Response.json({ detail: 'Invalid credentials' }, { status: 401 }));
  await expect(api.login('user@example.invalid', 'unused', 'unused')).rejects.toThrow('Invalid credentials');
  expect(replace).not.toHaveBeenCalled();
});

test('only a validated manager profile can mount the protected layout', async () => {
  for (const user of [{}, { id: 'employee', role: 'guard' }, { role: 'admin' }]) {
    fetch.mockResolvedValueOnce(Response.json(user));
    await expect(api.me()).rejects.toThrow('Manager account required');
  }
  const user = { id: 'manager', role: 'admin' };
  fetch.mockResolvedValueOnce(Response.json(user));
  await expect(api.me()).resolves.toEqual(user);
});

test('an unsuccessful logout is surfaced to the user', async () => {
  fetch.mockRejectedValueOnce(new Error('Offline'));
  await expect(api.logout()).rejects.toThrow('Offline');
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(api.logout()).resolves.toBeNull();
});
