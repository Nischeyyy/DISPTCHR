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
