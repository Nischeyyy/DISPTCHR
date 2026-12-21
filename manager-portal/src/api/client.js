const BASE = '/api';

export class AccessDenied extends Error {}

function unavailable(path, method) {
  if (path === '/auth/logout') return new Error('Sign-out could not be confirmed. Check your connection and try again.');
  if (path === '/auth/manager-login') return new Error('Sign-in could not be confirmed. Check your connection and try again with a fresh code.');
  if (method === 'GET' || path.endsWith('/directory')) return new Error('The service is temporarily unavailable. Try again shortly.');
  return new Error('We couldn’t confirm this change. Check the latest records before trying again.');
}

async function request(method, path, body, formData) {
  const headers = {};
  if (body && !formData) headers['Content-Type'] = 'application/json';
  const auth = path.startsWith('/auth/');
  const urgent = path.endsWith('/directory') || path.startsWith('/admin/scheduling/options') || path.startsWith('/admin/shift-swaps?') || path.startsWith('/sos/') || (method === 'GET' && path === '/ops/live-locations');
  const options = {
    method, headers, credentials: 'include',
    ...(auth || urgent ? { cache: 'no-store', signal: AbortSignal.timeout(auth && method !== 'GET' ? 20000 : 10000) } : {}),
    body: formData ? formData : body ? JSON.stringify(body) : undefined,
  };
  let res;
  try {
    res = await fetch(`${BASE}${path}`, options);
  } catch {
    throw unavailable(path, method);
  }

  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/manager-login') {
    window.location.replace('/manager/');
    throw new AccessDenied('Your session has expired. Sign in again.');
  }

  if (res.status === 403 && path === '/auth/me') throw new AccessDenied('Manager account required.');
  if (res.status === 204 && !['/auth/me', '/auth/manager-login'].includes(path)) return null;
  if (res.status >= 500) throw unavailable(path, method);

  let data;
  try {
    data = await res.json();
  } catch {
    // An edge proxy can return HTML or an empty body during an outage.
    throw unavailable(path, method);
  }
  if (data == null && (auth || !res.ok)) throw unavailable(path, method);
  if (!res.ok) {
    const detail = Array.isArray(data.detail)
      ? data.detail.map(item => [item.loc?.slice(1).join('.'), item.msg].filter(Boolean).join(' — ')).join(', ')
      : data.detail;
    throw Object.assign(new Error(detail || `Error ${res.status}`), { status: res.status });
  }
  return data;
}

async function roster(path, options) {
  const page = await request('POST', path, options);
  if (!Array.isArray(page?.guards) || !Number.isInteger(page.total) || page.total < 0 ||
      page.page !== options.page || (path.includes('compliance') && !page.counts)) {
    throw new Error('The roster could not be verified. Try again.');
  }
  return page;
}

async function allOptions(path, keys) {
  const options = Object.fromEntries(keys.map(key => [key, new Map()]));
  for (let page = 1; ; page++) {
    const data = await request('GET', path + (page === 1 ? '' : '?page=' + page));
    if (!data || data.page !== page || typeof data.has_more !== 'boolean') {
      throw new Error('Unable to load scheduling options.');
    }
    const previous = keys.reduce((n, key) => n + options[key].size, 0);
    for (const [key, list] of Object.entries(options)) {
      if (!Array.isArray(data[key])) throw new Error('Incomplete scheduling options. Try again.');
      for (const item of data[key]) {
        if (!item?.id) throw new Error('Incomplete scheduling options. Try again.');
        list.set(item.id, item);
      }
    }
    if (!data.has_more) break;
    if (previous === keys.reduce((n, key) => n + options[key].size, 0)) {
      throw new Error('Scheduling options changed. Please refresh.');
    }
  }
  return Object.fromEntries(Object.entries(options).map(([key, list]) => [key, [...list.values()]]));
}

async function shiftPage(path, filters) {
  const page = await request('POST', path + '/directory', filters);
  if (!Array.isArray(page?.shifts) || !Number.isInteger(page.total) || page.total < 0 ||
      page.page !== filters.page || page.size !== filters.size || !Number.isFinite(page.max_hours) ||
      page.shifts.length !== Math.min(page.size, Math.max(0, page.total - (page.page - 1) * page.size))) {
    throw new Error('The shift list changed. Refresh to see the latest schedule.');
  }
  return page;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  del: (path) => request('DELETE', path),

  // Auth
  login: (email, password, mfaCode) => request('POST', '/auth/manager-login', { email, password, mfa_code: mfaCode }),
  logout: () => request('POST', '/auth/logout'),
  me: async () => {
    const user = await request('GET', '/auth/me');
    if (typeof user?.id !== 'string' || !user.id.trim() || user.role !== 'admin') throw new AccessDenied('Manager account required.');
    return user;
  },

  // Dashboard
  dashboard: () => request('GET', '/admin/dashboard?time_zone=' + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')),

  // Guards
  guards: ({ query, page, size }) => roster('/admin/guards/directory', { query, page, size }),
  guard: (id) => request('GET', `/admin/guards/${id}`),
  createGuard: (body) => request('POST', '/admin/guards', body),
  updateGuard: (id, body) => request('PUT', `/admin/guards/${id}`, body),
  verifyEmployeeBadge: (token) => request('POST', '/admin/employee-badge/verify', { token }),

  // Sites
  sites: () => allOptions('/admin/sites', ['sites', 'projects']),
  createSite: (body) => request('POST', '/admin/sites', body),
  updateSite: (id, body) => request('PUT', `/admin/sites/${id}`, body),
  deleteSite: (id) => request('DELETE', `/admin/sites/${id}`),

  // Shifts
  schedulingOptions: () => allOptions('/admin/scheduling/options', ['guards', 'sites', 'projects']),
  shifts: filters => shiftPage('/admin/shifts', filters),
  createShift: (body) => request('POST', '/admin/shifts', body),
  updateShift: (id, body) => request('PUT', `/admin/shifts/${id}`, body),
  deleteShift: (id, revision) => request('DELETE', `/admin/shifts/${id}?expected_revision=${revision}`),

  // Open Shifts
  openShifts: filters => shiftPage('/admin/open-shifts', filters),
  createOpenShift: (body) => request('POST', '/admin/open-shifts', body),
  deleteOpenShift: (id) => request('DELETE', `/admin/open-shifts/${id}`),

  // Shift Swaps
  swaps: async ({ status, page, size }) => {
    const query = new URLSearchParams({ page, size });
    if (status) query.set('status', status);
    const result = await request('GET', '/admin/shift-swaps?' + query);
    if (!Array.isArray(result?.swaps) || result.page !== page || result.size !== size ||
        !Number.isInteger(result.total) || result.total < 0) {
      throw new Error('The swap queue could not be verified. Try again.');
    }
    return result;
  },
  swapDecision: async (id, action, reason, offerId) => {
    const receipt = await request('POST', `/admin/shift-swaps/${encodeURIComponent(id)}/decision`, {
      action, reason, offer_id: offerId ?? null,
    });
    if (receipt?.action !== action) throw new Error('Decision unconfirmed. Refresh the swap queue before retrying.');
    return receipt;
  },

  // Timeclock
  timeclock: (params = '') => request('GET', `/admin/timeclock${params}`),
  timeAdjustments: (id, before) => request('GET', '/admin/timeclock/' + encodeURIComponent(id) + '/adjustments' +
    (before ? '?before=' + encodeURIComponent(before) : '')),
  updateTimeclock: (id, body) => request('PUT', `/admin/timeclock/${id}`, body),
  approveTimeclock: (id, revision) => request('POST', `/admin/timeclock/${encodeURIComponent(id)}/approve`, { expected_revision: revision }),

  // Incidents
  incidents: (params = '') => request('GET', `/admin/incidents${params}`),
  incident: id => request('GET', '/incidents/' + encodeURIComponent(id)),
  updateIncident: (id, body) => request('PATCH', `/incidents/${encodeURIComponent(id)}/status`, body),
  incidentPhoto: (id, photo) => `${BASE}/incidents/${encodeURIComponent(id)}/photos/${encodeURIComponent(photo)}`,
  selfie: (id, capture) => `${BASE}/admin/timeclock/${encodeURIComponent(id)}/selfies/${encodeURIComponent(capture)}`,

  // SOS
  sosActive: () => request('GET', '/sos/active'),
  sosHistory: (filters) => request('POST', '/sos/history/directory', filters),
  sosAck: (id) => request('POST', `/sos/${id}/acknowledge`),
  sosResolve: (id) => request('POST', `/sos/${id}/resolve`),

  // Payroll
  payroll: (params = '') => request('GET', `/admin/payroll${params}`),
  payrollGuards: () => request('GET', '/admin/payroll/guards'),
  createPayroll: (body) => request('POST', '/admin/payroll', body),
  updatePayroll: (id, body) => request('PUT', `/admin/payroll/${id}`, body),
  calculatePayroll: (body) => request('POST', '/admin/payroll/calculate', body),
  refreshPayrollHours: async (id, revision) => {
    const row = await request('POST', '/admin/payroll/' + encodeURIComponent(id) + '/refresh-hours',
      { expected_revision: revision });
    if (row?.id !== id || row.revision !== revision + 1 || !Array.isArray(row.line_items) ||
        !row.line_items.length || ![row.hours_regular, row.hours_overtime, row.net].every(Number.isFinite)) {
      throw new Error('Refresh unconfirmed. Reopen the saved draft to check the hours.');
    }
    return row;
  },
  parseTimesheet: (formData, params = '') => request('POST', `/admin/payroll/parse-timesheet${params ? `?${params}` : ''}`, null, formData),
  bulkCreatePayroll: (entries) => request('POST', '/admin/payroll/bulk-create', entries),
  deletePayroll: (id, revision) => request('DELETE', `/admin/payroll/${id}?expected_revision=${revision}`),
  payrollStub: (id) => request('GET', `/payroll/${id}/stub`),
  payrollPreferences: () => request('GET', '/admin/preferences/payroll'),
  updatePayrollPreferences: (body) => request('PATCH', '/admin/preferences/payroll', body),

  // Announcements
  announcements: (before) => request('GET', '/admin/announcements?limit=25' + (before ? '&before=' + encodeURIComponent(before) : '')),
  announcementSites: () => allOptions('/admin/announcements/sites', ['sites']),
  createAnnouncement: (body) => request('POST', '/admin/announcements', body),
  deleteAnnouncement: (id) => request('DELETE', `/admin/announcements/${id}`),

  // Compliance
  compliance: options => roster('/admin/compliance/directory', options),

  // Live locations
  liveLocations: () => request('GET', '/ops/live-locations'),
};
