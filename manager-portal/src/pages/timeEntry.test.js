import { expect, test } from 'vitest';
import { localMinute, timeEntryChanges, adjustmentPayload, timeclockQuery } from './timeEntry.js';

const entry = { clock_in: '2026-06-01T16:45:22.115+00:00', clock_out: null };
const form = { clock_in: localMinute(entry.clock_in), clock_out: '', notes: '' };

test('a note edit does not silently change the time or seconds', () => {
  expect(timeEntryChanges(entry, form)).toEqual({});
  expect(timeEntryChanges(entry, { ...form, notes: 'Reviewed' })).toEqual({ notes: 'Reviewed' });
});

test('a new local end time is sent with its UTC offset applied', () => {
  const expected = new Date(2026, 5, 1, 20, 10).toISOString();
  expect(timeEntryChanges(entry, { ...form, clock_out: '2026-06-01T20:10' })).toEqual({ clock_out: expected });
  expect(() => timeEntryChanges(entry, { ...form, clock_in: '' })).toThrow(/cleared/);
});

test('register search preserves literal text and changes pages by cursor', () => {
  const params = new URLSearchParams(timeclockQuery('pending', '  Site & Gate  ', 'entry#2'));
  expect(Object.fromEntries(params)).toEqual({ search: 'Site & Gate', before: 'entry#2', state: 'pending', limit: '25' });
  expect(timeclockQuery('all', '')).toBe('?limit=25&state=all');
});

test('a manual hours correction requires a closed record and an explicit reason', () => {
  const closed = { ...entry, clock_out: '2026-06-01T20:30:01Z', revision: 4 };
  const edit = { ...form, clock_out: localMinute(closed.clock_out), override: true, hours: '3.5', notes: ' Log review ' };
  expect(adjustmentPayload(closed, edit)).toEqual({ expected_revision: 4, hours_worked: 3.5, notes: 'Log review' });
  expect(() => adjustmentPayload(closed, { ...edit, notes: ' ' })).toThrow(/reason/);
  expect(() => adjustmentPayload(entry, edit)).toThrow(/separately/);
  expect(() => adjustmentPayload(closed, { ...edit, hours: '' })).toThrow(/between/);
});
