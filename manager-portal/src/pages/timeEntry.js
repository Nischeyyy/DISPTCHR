import { format, parseISO } from 'date-fns';

export function localMinute(value) {
  return value ? format(parseISO(value), "yyyy-MM-dd'T'HH:mm") : '';
}

export function timeEntryChanges(entry, form) {
  const changes = {};
  for (const key of ['clock_in', 'clock_out']) {
    // Preserve original precision and UTC offset when only the notes changed.
    if (localMinute(entry[key]) === form[key]) continue;
    if (!form[key]) throw new Error('An existing clock time cannot be cleared.');
    const date = parseISO(form[key]);
    if (localMinute(date.toISOString()) !== form[key]) throw new Error('Choose a valid local time.');
    changes[key] = date.toISOString();
  }
  if ((entry.notes ?? '') !== form.notes) changes.notes = form.notes;
  return changes;
}

export function timeclockQuery(state, search, before) {
  const params = new URLSearchParams({ limit: '25', state });
  if (search.trim()) params.set('search', search.trim());
  if (before) params.set('before', before);
  return '?' + params.toString();
}

export function adjustmentPayload(entry, form) {
  const notes = form.notes.trim();
  if (!notes) throw new Error('Enter a reason for this adjustment.');
  const changes = timeEntryChanges(entry, form);
  if (form.override) {
    if (!entry.clock_out || changes.clock_in || changes.clock_out) {
      throw new Error('Adjust worked hours separately from the clock times after clock-out.');
    }
    const hours = Number(form.hours);
    if (!String(form.hours).trim() || !Number.isFinite(hours) || hours < 0 || hours > 24) {
      throw new Error('Enter worked hours between 0 and 24.');
    }
    changes.hours_worked = hours;
  }
  return { ...changes, notes, expected_revision: entry.revision ?? 0 };
}
