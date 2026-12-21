import { describe, expect, it } from 'vitest';
import { firstAllowedManagerPath, hasManagerPermission, MANAGER_PERMISSIONS, workspaceAccessKey } from './permissions.js';

describe('manager access controls', () => {
  it('fails closed when permissions are absent or malformed', () => {
    expect(hasManagerPermission({}, MANAGER_PERMISSIONS.dashboard)).toBe(false);
    expect(hasManagerPermission({ manager_permissions: null }, MANAGER_PERMISSIONS.dashboard)).toBe(false);
    expect(hasManagerPermission({ manager_permissions: 'dashboard.view' }, MANAGER_PERMISSIONS.dashboard)).toBe(false);
  });

  it('grants only explicitly assigned permissions', () => {
    const user = { manager_permissions: [MANAGER_PERMISSIONS.payroll] };
    expect(hasManagerPermission(user, MANAGER_PERMISSIONS.payroll)).toBe(true);
    expect(hasManagerPermission(user, MANAGER_PERMISSIONS.guards)).toBe(false);
    expect(firstAllowedManagerPath(user)).toBe('/payroll');
  });

  it('keeps a no-access manager on the dashboard boundary', () => {
    expect(firstAllowedManagerPath({ manager_permissions: [] })).toBe('/dashboard');
  });
});

describe('open manager workspaces', () => {
  const user = { manager_permissions: ['guards.manage', 'dashboard.view', 'scheduling.manage'] };
  it('clears data scoped to a changed assignment and keeps unrelated edits', () => {
    const changed = { ...user, work_locations_revision: 1 };
    for (const page of ['sites', 'shifts', 'open-shifts', 'swaps', 'timeclock', 'live', 'sos',
      'guards', 'incidents', 'announcements', 'dashboard']) {
      expect(workspaceAccessKey(page, user)).not.toBe(workspaceAccessKey(page, changed));
      expect(workspaceAccessKey(page, user)).toBe(workspaceAccessKey(page, { ...user, work_locations_revision: 0 }));
    }
    for (const page of ['payroll', 'workspaces', 'compliance']) {
      expect(workspaceAccessKey(page, user)).toBe(workspaceAccessKey(page, changed));
    }
  });

  it('clears guard and dashboard details when access to related records changes', () => {
    for (const page of ['dashboard', 'guards']) {
      const key = workspaceAccessKey(page, user);
      expect(key).toBe(workspaceAccessKey(page, { manager_permissions: [...user.manager_permissions].reverse() }));
      expect(key).not.toBe(workspaceAccessKey(page, { manager_permissions: ['guards.manage', 'dashboard.view'] }));
    }
  });
});
