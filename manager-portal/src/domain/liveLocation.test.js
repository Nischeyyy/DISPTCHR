import { expect, it } from 'vitest';
import { liveLocation } from './liveLocation.js';

const row = {
  last_lat: 0, last_lng: -79, project: { name: 'Event' }, site: { name: 'HQ' },
  clock_in: '2026-01-01T08:00Z', last_ping_ts: '2026-01-01T09:00Z', stale: false,
};

it('uses project and real last coordinates, including zero', () => {
  expect(liveLocation(row)).toMatchObject({
    name: 'Event', mapUrl: 'https://maps.google.com/?q=0,-79', label: 'Recent GPS',
    observedAt: new Date(row.last_ping_ts),
  });
});

it('separates clock-in from stale, missing and invalid GPS fixes', () => {
  expect(liveLocation({ ...row, last_ping_ts: null })).toMatchObject({
    label: 'Clock-in only', observedAt: new Date(row.clock_in),
  });
  expect(liveLocation({ ...row, stale: true }).label).toBe('Stale');
  expect(liveLocation({ ...row, last_ping_ts: 'unknown' }).label).toBe('Stale');
  for (const last_lat of [null, undefined, NaN, 100, '42']) {
    expect(liveLocation({ ...row, last_lat })).toMatchObject({ label: 'No GPS', mapUrl: null });
  }
});
