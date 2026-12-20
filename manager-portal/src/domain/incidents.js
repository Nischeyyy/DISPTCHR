export const statuses = ['submitted', 'open', 'under_review', 'escalated', 'resolved', 'closed'];

export function incidentQuery({ status, severity, mine, search, before }) {
  const params = new URLSearchParams({ limit: '25' });
  if (status) params.set('status', status);
  if (severity) params.set('severity', severity);
  if (mine) params.set('mine', 'true');
  if (search?.trim()) params.set('search', search.trim());
  if (before) params.set('before', before);
  return '?' + params;
}

export function reviewPayload(report, { status, owner, note, internal }) {
  const change = { status, expected_revision: report.revision ?? 0 };
  if (owner !== (report.assigned_to ?? '')) change.assigned_to = owner || null;
  if (note.trim()) change.note = note.trim();
  if (internal.trim()) change.internal_note = internal.trim();
  return change;
}
