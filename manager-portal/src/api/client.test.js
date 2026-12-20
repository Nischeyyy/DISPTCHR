import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AccessDenied, api } from './client.js';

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
  await expect(api.logout()).rejects.toThrow('Sign-out could not be confirmed');
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(api.logout()).resolves.toBeNull();
});

test.each([
  [502, '<html>Gateway error</html>'],
  [503, '{"detail":"database address"}'],
  [200, '<html>Unexpected maintenance response</html>'],
  [200, 'null'],
  [204, null],
])('an unavailable session response (%s) stays on the current page for retry', async (status, body) => {
  fetch.mockResolvedValueOnce(new Response(body, { status }));
  await expect(api.me()).rejects.toThrow('temporarily unavailable');
  expect(replace).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledWith('/api/auth/me', expect.objectContaining({
    cache: 'no-store', credentials: 'include', signal: expect.any(AbortSignal),
  }));
});

test('a refused session is different from an unavailable service', async () => {
  fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(api.me()).rejects.toBeInstanceOf(AccessDenied);
  fetch.mockResolvedValueOnce(Response.json({ role: 'admin', id: ' ' }));
  await expect(api.me()).rejects.toBeInstanceOf(AccessDenied);
});

test('timeouts never replay sign-in credentials or writes', async () => {
  fetch.mockRejectedValueOnce(new DOMException('Timeout', 'TimeoutError'));
  await expect(api.login('test@example.invalid', 'unused', 'unused')).rejects.toThrow('fresh code');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  fetch.mockResolvedValueOnce(new Response('upstream details', { status: 502 }));
  await expect(api.post('/admin/shifts', {})).rejects.toThrow('Check the latest records');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(replace).not.toHaveBeenCalled();
});

test('employee searches stay in request bodies and incomplete results cannot look empty', async () => {
  const search = { query: 'Roster.name', page: 2, size: 25 };
  fetch.mockResolvedValueOnce(Response.json({ guards: [], total: 25, page: 2 }));
  await api.guards(search);
  expect(fetch).toHaveBeenCalledWith('/api/admin/guards/directory',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(search), cache: 'no-store' }));
  fetch.mockResolvedValueOnce(Response.json({ guards: [], total: 25, page: 2 }));
  await expect(api.compliance({ ...search, status: 'expiring' })).rejects.toThrow('roster');
  expect(fetch.mock.calls[1][0]).toBe('/api/admin/compliance/directory');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ ...search, status: 'expiring' });
});

test('scheduling joins multiple pages and never silently presents a partial list', async () => {
  const options = { guards: [{ id: 'a' }], sites: [{ id: 'site' }], projects: [] };
  fetch.mockImplementationOnce(async () => Response.json({ ...options, page: 1, has_more: true }))
    .mockImplementationOnce(async () => Response.json({ ...options, page: 2, has_more: false, guards: [{ id: 'b' }] }));
  expect(await api.schedulingOptions()).toEqual({ ...options, guards: [{ id: 'a' }, { id: 'b' }] });
  expect(fetch.mock.calls[1][0]).toBe('/api/admin/scheduling/options?page=2');
  fetch.mockImplementationOnce(async () => Response.json({ ...options, page: 1, has_more: true }))
    .mockImplementationOnce(async () => Response.json({ page: 2, has_more: false }));
  await expect(api.schedulingOptions()).rejects.toThrow('Incomplete scheduling');
});

test('shift search and length filters stay out of URLs and fail on an incomplete page', async () => {
  const filters = { query: 'Roster.name', page: 2, size: 1, duration: [1.5, 2], period: 'all' };
  const page = { page: 2, size: 1, max_hours: 4, total: 2, shifts: [{ id: 'second' }] };
  fetch.mockResolvedValueOnce(Response.json(page));
  expect(await api.shifts(filters)).toEqual(page);
  expect(fetch).toHaveBeenCalledWith('/api/admin/shifts/directory',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(filters), cache: 'no-store' }));
  fetch.mockResolvedValueOnce(Response.json({ ...page, shifts: [] }));
  await expect(api.openShifts(filters)).rejects.toThrow('shift list changed');
  expect(fetch.mock.calls[1][0]).toBe('/api/admin/open-shifts/directory');
});

test('sites and announcement recipients include the final authorized page', async () => {
  for (const read of [api.sites, api.announcementSites]) {
    fetch.mockResolvedValueOnce(Response.json({ sites: [{ id: 'a' }], projects: [], page: 1, has_more: true }))
      .mockResolvedValueOnce(Response.json({ sites: [{ id: 'b' }], projects: [], page: 2, has_more: false }));
    expect((await read()).sites.map(site => site.id)).toEqual(['a', 'b']);
  }
});

test('manager swaps verify paging and bind a review to its displayed volunteer offer', async () => {
  fetch.mockResolvedValueOnce(Response.json({ page: 3, size: 25, total: 51, swaps: [{ id: "request" }] }));
  await api.swaps({ status: 'accepted', page: 3, size: 25 });
  expect(fetch.mock.calls[0][0]).toBe('/api/admin/shift-swaps?page=3&size=25&status=accepted');
  fetch.mockResolvedValueOnce(Response.json({ action: 'approve' }));
  await api.swapDecision('request', 'approve', 'Confirmed', 'offer');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ action: 'approve', reason: 'Confirmed', offer_id: 'offer' });
  fetch.mockResolvedValueOnce(Response.json({ action: 'reject' }));
  await expect(api.swapDecision('request', 'approve', null, 'offer')).rejects.toThrow('unconfirmed');
  fetch.mockResolvedValueOnce(Response.json({ swaps: [] }));
  await expect(api.swaps({ page: 1, size: 25 })).rejects.toThrow('queue');
});

test('a saved payroll refresh must match its draft and advance the version', async () => {
  const row = { id: 'run', revision: 4, line_items: [{ hours: 7.75 }], hours_regular: 7.75, hours_overtime: 0, net: 155 };
  fetch.mockResolvedValueOnce(Response.json(row));
  await expect(api.refreshPayrollHours('run', 3)).resolves.toEqual(row);
  expect(fetch.mock.calls[0][0]).toBe('/api/admin/payroll/run/refresh-hours');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ expected_revision: 3 });
  for (const invalid of [{ revision: 3 }, { id: 'other' }, { line_items: [] }, { net: null }]) {
    fetch.mockResolvedValueOnce(Response.json({ ...row, ...invalid }));
    await expect(api.refreshPayrollHours('run', 3)).rejects.toThrow('unconfirmed');
  }
});
