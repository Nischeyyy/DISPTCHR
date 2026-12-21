export const MANAGER_PERMISSIONS = {
  dashboard: 'dashboard.view',
  sos: 'sos.manage',
  live: 'locations.view',
  guards: 'guards.manage',
  'badge-verify': 'guards.manage',
  sites: 'sites.manage',
  shifts: 'scheduling.manage',
  'open-shifts': 'scheduling.manage',
  swaps: 'scheduling.manage',
  timeclock: 'timeclock.manage',
  incidents: 'incidents.manage',
  payroll: 'payroll.manage',
  announcements: 'announcements.manage',
  compliance: 'compliance.view',
};

export function hasManagerPermission(user, permission) {
  const assigned = user?.manager_permissions;
  return Array.isArray(assigned) && assigned.includes(permission);
}

export function firstAllowedManagerPath(user) {
  const firstEntry = Object.entries(MANAGER_PERMISSIONS).find(([, permission]) =>
    hasManagerPermission(user, permission)
  );
  return firstEntry ? `/${firstEntry[0]}` : '/dashboard';
}

// Drop detail pages and open editors when their underlying permissions change.
// Keep unrelated drafts (such as payroll) intact during a location reassignment.
const locationPages = new Set(['dashboard', 'guards', 'sites', 'shifts', 'open-shifts', 'swaps',
  'timeclock', 'incidents', 'sos', 'live', 'announcements']);

export function workspaceAccessKey(route, user) {
  if (!locationPages.has(route)) return route;
  const related = route === 'guards' ? ['shifts', 'timeclock'] :
    route === 'dashboard' ? Object.keys(MANAGER_PERMISSIONS) : [];
  const grants = related.filter(key => hasManagerPermission(user, MANAGER_PERMISSIONS[key]));
  return [route, user.work_locations_revision ?? 0, ...grants].join(':');
}
