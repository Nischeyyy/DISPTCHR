import { expect, test } from 'vitest';
import { localMinute, timeEntryChanges } from './timeEntry.js';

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
