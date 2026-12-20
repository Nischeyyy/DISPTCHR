import { describe, expect, it } from 'vitest';
import { announcementPayload, openShiftPayload, selectAssignment, shiftLocation, shiftInputTime, shiftPayload, sitePayload } from './adminForms.js';

describe('manager form API contracts', () => {
  it('prefills only currently available locations when scheduling from the map', () => {
    const sites = [{ id: 'A' }];
    const projects = [{ id: 'event', site_id: 'A' }];
    expect(shiftLocation('A', 'site', sites, projects)).toEqual({ site_id: 'A', project_id: '' });
    expect(shiftLocation('event', 'project', sites, projects)).toEqual({ site_id: 'A', project_id: 'event' });
    expect(shiftLocation('event', 'project', [], projects)).toEqual({ site_id: '', project_id: 'event' });
    expect(shiftLocation('A', 'site', [], projects)).toEqual({ site_id: '', project_id: '' });
    expect(shiftLocation('event', 'project', sites, [])).toEqual({ site_id: '', project_id: '' });
  });
  it('sends local wall time as UTC for posted and assigned shifts', () => {
    for (const start of ['2026-12-31T23:15', '2026-07-01T08:30']) {
      const expected = new Date(start).toISOString();
      expect(shiftPayload({ pay_rate: 25, start }).start).toBe(expected);
      expect(openShiftPayload({ pay_rate: 25, start }).start).toBe(expected);
      expect(shiftInputTime(expected)).toBe(start);
    }
  });

  it('preserves the exact instant on edits and rejects invalid times', () => {
    const start = '2026-11-01T06:30:20.123456+00:00';
    expect(shiftPayload({ pay_rate: 25, start: shiftInputTime(start) }, { start }).start).toBe(start);
    expect(() => shiftPayload({ pay_rate: 25, start: '2026-02-31T10:00' })).toThrow('valid local time');
    if (Intl.DateTimeFormat().resolvedOptions().timeZone === 'America/Toronto') {
      expect(() => openShiftPayload({ pay_rate: 25, start: '2026-03-08T02:30' })).toThrow('daylight saving');
      expect(shiftPayload({ pay_rate: 25, start: '2026-07-01T08:30' }).start).toBe('2026-07-01T12:30:00.000Z');
    }
  });
  it('maps site geofence fields to the backend contract', () => {
    expect(sitePayload({
      name: 'HQ', address: '1 Main St', latitude: '43.1', longitude: '-79.2',
      geofence_radius_m: '250', client_name: '', city: '',
    })).toMatchObject({ latitude: 43.1, longitude: -79.2, geofence_radius_m: 250 });
  });

  it('requires an explicit hourly rate and preserves zero and cents', () => {
    for (const payload of [shiftPayload, openShiftPayload]) {
      for (const pay_rate of [undefined, '', ' ', -1, '2.345', '1001']) {
        expect(() => payload({ pay_rate })).toThrow('hourly rate');
      }
      expect(payload({ pay_rate: 0 }).pay_rate).toBe(0);
      expect(payload({ pay_rate: '27.55' }).pay_rate).toBe(27.55);
    }
  });

  it('preserves the backend open-shift capacity field', () => {
    const payload = openShiftPayload({ project_id: 'project-1', pay_rate: '27.50', spots_available: '3', urgent: true });
    expect(payload).toMatchObject({ pay_rate: 27.5, spots_available: 3, urgent: true });
    expect(payload.project_id).toBe('project-1');
    expect(payload).not.toHaveProperty('slots');
  });

  it('clears a scheduled project and omits an empty open-shift project', () => {
    expect(shiftPayload({ pay_rate: 25, site_id: '', project_id: '' })).toMatchObject({ site_id: null, project_id: null });
    expect(openShiftPayload({ pay_rate: 25, site_id: '', project_id: '', spots_available: 1 })).toMatchObject({ site_id: undefined, project_id: undefined });
  });

  it('uses severity and omits an empty announcement target', () => {
    const payload = announcementPayload({ title: 'Notice', body: 'Message', severity: 'critical', site_id: '' });
    expect(payload.severity).toBe('critical');
    expect(payload.site_id).toBeUndefined();
    expect(payload).not.toHaveProperty('priority');
  });
});

describe('temporary assignments', () => {
  const projects = [{ id: 'event' }, { id: 'linked', site_id: 'parent' }];
  const sites = [{ id: 'parent' }];
  it('clears the previous site for a standalone assignment', () => {
    expect(selectAssignment('event', projects, sites)).toEqual({ project_id: 'event', site_id: '' });
  });
  it('uses the parent site only when it is in the scheduling directory', () => {
    expect(selectAssignment('linked', projects, sites)).toEqual({ project_id: 'linked', site_id: 'parent' });
    expect(selectAssignment('linked', projects, [])).toEqual({ project_id: 'linked', site_id: '' });
  });
});

it('sends the revision opened for editing and leaves creation unversioned', () => {
  const form = { pay_rate: 25 };
  expect(shiftPayload(form)).not.toHaveProperty('expected_revision');
  expect(shiftPayload(form, {}).expected_revision).toBe(0);
  expect(shiftPayload(form, { instructions_revision: 7 }).expected_revision).toBe(7);
});
