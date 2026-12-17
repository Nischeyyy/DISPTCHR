import { describe, expect, it } from 'vitest';
import { announcementPayload, openShiftPayload, shiftInputTime, shiftPayload, sitePayload } from './adminForms.js';

describe('manager form API contracts', () => {
  it('sends local wall time as UTC for posted and assigned shifts', () => {
    for (const start of ['2026-12-31T23:15', '2026-07-01T08:30']) {
      const expected = new Date(start).toISOString();
      expect(shiftPayload({ start }).start).toBe(expected);
      expect(openShiftPayload({ start }).start).toBe(expected);
      expect(shiftInputTime(expected)).toBe(start);
    }
  });

  it('preserves the exact instant on edits and rejects invalid times', () => {
    const start = '2026-11-01T06:30:20.123456+00:00';
    expect(shiftPayload({ start: shiftInputTime(start) }, { start }).start).toBe(start);
    expect(() => shiftPayload({ start: '2026-02-31T10:00' })).toThrow('valid local time');
    if (Intl.DateTimeFormat().resolvedOptions().timeZone === 'America/Toronto') {
      expect(() => openShiftPayload({ start: '2026-03-08T02:30' })).toThrow('daylight saving');
      expect(shiftPayload({ start: '2026-07-01T08:30' }).start).toBe('2026-07-01T12:30:00.000Z');
    }
  });
  it('maps site geofence fields to the backend contract', () => {
    expect(sitePayload({
      name: 'HQ', address: '1 Main St', latitude: '43.1', longitude: '-79.2',
      geofence_radius_m: '250', client_name: '', city: '',
    })).toMatchObject({ latitude: 43.1, longitude: -79.2, geofence_radius_m: 250 });
  });

  it('preserves the backend open-shift capacity field', () => {
    const payload = openShiftPayload({ project_id: 'project-1', pay_rate: '27.50', spots_available: '3', urgent: true });
    expect(payload).toMatchObject({ pay_rate: 27.5, spots_available: 3, urgent: true });
    expect(payload.project_id).toBe('project-1');
    expect(payload).not.toHaveProperty('slots');
  });

  it('clears a scheduled project and omits an empty open-shift project', () => {
    expect(shiftPayload({ site_id: '', project_id: '' })).toMatchObject({ site_id: null, project_id: null });
    expect(openShiftPayload({ site_id: '', project_id: '', spots_available: 1 })).toMatchObject({ site_id: undefined, project_id: undefined });
  });

  it('uses severity and omits an empty announcement target', () => {
    const payload = announcementPayload({ title: 'Notice', body: 'Message', severity: 'critical', site_id: '' });
    expect(payload.severity).toBe('critical');
    expect(payload.site_id).toBeUndefined();
    expect(payload).not.toHaveProperty('priority');
  });
});
