import { expect, test } from 'vitest';
import { incidentQuery, reviewPayload } from './incidents.js';

test('literal search and paging preserve the reviewer and unresolved filters', () => {
  const query = incidentQuery({ status: 'unresolved', mine: true, severity: 'high', search: ' A&B ', before: '123' });
  expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
    limit: '25', status: 'unresolved', mine: 'true', severity: 'high', search: 'A&B', before: '123',
  });
  expect(incidentQuery({ search: '  ' })).toBe('?limit=25');
});

test('review separates internal notes and distinguishes leaving an owner alone from clearing one', () => {
  const report = { assigned_to: 'm', revision: 7 };
  const draft = { owner: 'm', status: 'open', note: ' ', internal: ' Check log ' };
  expect(reviewPayload(report, draft)).toEqual({ status: 'open', expected_revision: 7, internal_note: 'Check log' });
  expect(reviewPayload(report, { ...draft, owner: '', note: ' Received ' })).toMatchObject({
    assigned_to: null, note: 'Received', internal_note: 'Check log',
  });
});
