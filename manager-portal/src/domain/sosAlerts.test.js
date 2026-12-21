import { describe, expect, it } from 'vitest';
import { canResolveSos, hasNewSos, isActiveSos, sosCreatedAt, sosMapUrl } from './sosAlerts.js';

describe('SOS API contract', () => {
  it('alarms on replacement alerts even if the total has not changed', () => {
    const previous = new Set(['first']);
    expect(hasNewSos(previous, [{ id: 'second', status: 'active' }])).toBe(true);
    expect(hasNewSos(previous, [{ id: 'first', status: 'active' }])).toBe(false);
    expect(hasNewSos(previous, [{ id: 'second', status: 'acknowledged' }])).toBe(false);
  });

  it('uses backend lifecycle states for manager actions', () => {
    expect(isActiveSos({ status: 'active' })).toBe(true);
    expect(isActiveSos({ status: 'triggered' })).toBe(false);
    expect(canResolveSos({ status: 'active' })).toBe(true);
    expect(canResolveSos({ status: 'acknowledged' })).toBe(true);
    expect(canResolveSos({ status: 'resolved' })).toBe(false);
  });

  it('uses the backend creation timestamp', () => {
    expect(sosCreatedAt({ created_at: '2026-11-23T10:00:00Z' })).toBe('2026-11-23T10:00:00Z');
    expect(sosCreatedAt({ triggered_at: 'legacy' })).toBeNull();
  });

  it('only creates a map link for real coordinates', () => {
    expect(sosMapUrl({ latitude: 43.65, longitude: -79.38 })).toBe('https://maps.google.com/?q=43.65,-79.38');
    expect(sosMapUrl({ latitude: 0, longitude: 0, location_available: false })).toBeNull();
    expect(sosMapUrl({ latitude: 91, longitude: -79.38 })).toBeNull();
    expect(sosMapUrl({ latitude: null, longitude: null })).toBeNull();
    expect(sosMapUrl({ latitude: 43.65, longitude: null })).toBeNull();
  });
});
