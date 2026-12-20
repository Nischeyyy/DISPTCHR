const BASE = '/api';

async function request(method, path, body, formData) {
  const headers = {};
  if (body && !formData) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    credentials: 'include',
    ...(path.startsWith('/sos/') || (method === 'GET' && path === '/ops/live-locations')
      ? { cache: 'no-store', signal: AbortSignal.timeout(10000) } : {}),
    body: formData ? formData : body ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/manager-login') {
    window.location.replace('/manager/');
    throw new Error('Your session has expired. Sign in again.');
  }

  if (res.status === 204) return null;

  const data = await res.json();
  if (!res.ok) {
    const detail = Array.isArray(data.detail)
      ? data.detail.map(item => [item.loc?.slice(1).join('.'), item.msg].filter(Boolean).join(' — ')).join(', ')
      : data.detail;
    throw new Error(detail || `Error ${res.status}`);
  }
  return data;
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
    if (!user?.id || user.role !== 'admin') throw new Error('Manager account required.');
    return user;
  },

  // Dashboard
  dashboard: () => request('GET', '/admin/dashboard?time_zone=' + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')),

  // Guards
  guards: () => request('GET', '/admin/guards'),
  guard: (id) => request('GET', `/admin/guards/${id}`),
  createGuard: (body) => request('POST', '/admin/guards', body),
  updateGuard: (id, body) => request('PUT', `/admin/guards/${id}`, body),
  verifyEmployeeBadge: (token) => request('POST', '/admin/employee-badge/verify', { token }),

  // Sites
  sites: () => request('GET', '/admin/sites'),
  createSite: (body) => request('POST', '/admin/sites', body),
  updateSite: (id, body) => request('PUT', `/admin/sites/${id}`, body),
  deleteSite: (id) => request('DELETE', `/admin/sites/${id}`),

  // Shifts
  schedulingOptions: () => request('GET', '/admin/scheduling/options'),
  shifts: (params = '') => request('GET', `/admin/shifts${params}`),
  createShift: (body) => request('POST', '/admin/shifts', body),
  updateShift: (id, body) => request('PUT', `/admin/shifts/${id}`, body),
  deleteShift: (id, revision) => request('DELETE', `/admin/shifts/${id}?expected_revision=${revision}`),

  // Open Shifts
  openShifts: () => request('GET', '/admin/open-shifts'),
  createOpenShift: (body) => request('POST', '/admin/open-shifts', body),
  deleteOpenShift: (id) => request('DELETE', `/admin/open-shifts/${id}`),

  // Shift Swaps
  swaps: (status) => request('GET', `/admin/shift-swaps${status ? `?status=${status}` : ''}`),
  swapDecision: (id, action, reason) => request('POST', `/admin/shift-swaps/${id}/decision`, { action, reason }),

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
  sosHistory: () => request('GET', '/sos/history'),
  sosAck: (id) => request('POST', `/sos/${id}/acknowledge`),
  sosResolve: (id) => request('POST', `/sos/${id}/resolve`),

  // Payroll
  payroll: (params = '') => request('GET', `/admin/payroll${params}`),
  payrollGuards: () => request('GET', '/admin/payroll/guards'),
  createPayroll: (body) => request('POST', '/admin/payroll', body),
  updatePayroll: (id, body) => request('PUT', `/admin/payroll/${id}`, body),
  calculatePayroll: (body) => request('POST', '/admin/payroll/calculate', body),
  parseTimesheet: (formData, params = '') => request('POST', `/admin/payroll/parse-timesheet${params ? `?${params}` : ''}`, null, formData),
  bulkCreatePayroll: (entries) => request('POST', '/admin/payroll/bulk-create', entries),
  deletePayroll: (id, revision) => request('DELETE', `/admin/payroll/${id}?expected_revision=${revision}`),
  payrollStub: (id) => request('GET', `/payroll/${id}/stub`),
  payrollPreferences: () => request('GET', '/admin/preferences/payroll'),
  updatePayrollPreferences: (body) => request('PATCH', '/admin/preferences/payroll', body),

  // Announcements
  announcements: (before) => request('GET', '/admin/announcements?limit=25' + (before ? '&before=' + encodeURIComponent(before) : '')),
  announcementSites: () => request('GET', '/admin/announcements/sites'),
  createAnnouncement: (body) => request('POST', '/admin/announcements', body),
  deleteAnnouncement: (id) => request('DELETE', `/admin/announcements/${id}`),

  // Compliance
  compliance: () => request('GET', '/admin/compliance'),

  // Live locations
  liveLocations: () => request('GET', '/ops/live-locations'),
};
