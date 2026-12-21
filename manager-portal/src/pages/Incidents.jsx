import LoadingState from "../components/ui/loading-state";
import { useSearchParams } from 'react-router-dom';
import { statuses as STATUSES, incidentQuery, reviewPayload } from '../domain/incidents.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import PrivateImage from '../components/PrivateImage.jsx';
import { api } from '../api/client.js';
import { useAutoRefresh } from '../hooks/useAutoRefresh.js';
import PageHeader from '../components/PageHeader.jsx';
import Badge from '../components/Badge.jsx';
import Modal from '../components/Modal.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { FileText, Eye } from 'lucide-react';
import { format, parseISO } from 'date-fns';

const FILTERS = ['', 'unresolved', ...STATUSES];

export default function Incidents() {
  const [params, setParams] = useSearchParams();
  const filter = FILTERS.includes(params.get('status')) ? params.get('status') : '';
  const reportId = params.get('report');
  const [incidents, setIncidents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [mine, setMine] = useState(false);
  const [severity, setSeverity] = useState('');
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState([]);
  const [next, setNext] = useState(null);
  const [viewModal, setViewModal] = useState(null);
  const [statusUpdate, setStatusUpdate] = useState('');
  const [owner, setOwner] = useState('');
  const [note, setNote] = useState('');
  const [internal, setInternal] = useState('');
  const [reviewError, setReviewError] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const version = useRef(0);
  const query = incidentQuery({ status: filter, severity, mine, search, before: pages.at(-1) });

  function changeParam(key, value) {
    const updated = new URLSearchParams(params);
    if (value) updated.set(key, value);
    else updated.delete(key);
    setParams(updated, { replace: true });
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      if (term.trim() !== search) { setSearch(term.trim()); setPages([]); }
    }, 250);
    return () => clearTimeout(timer);
  }, [term, search]);

  const load = useCallback(async () => {
    const request = ++version.current;
    try {
      const result = await api.incidents(query);
      if (request !== version.current) return;
      setIncidents(result.incidents);
      setNext(result.next_cursor);
      setLoadError('');
    } catch (reason) {
      if (request === version.current) setLoadError(reason.message || 'Unable to load incidents.');
    } finally { if (request === version.current) setLoading(false); }
  }, [query]);
  useEffect(() => {
    setLoading(true);
    load();
    return () => { version.current++; };
  }, [load]);
  useAutoRefresh(() => { if (!reportId) load(); }, 30_000);

  useEffect(() => {
    let current = true;
    setViewModal(null);
    setReviewError('');
    setNote('');
    setInternal('');
    if (!reportId) return;
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(reportId)) {
      setReviewError('Invalid report link.');
      return;
    }
    api.incident(reportId).then(report => {
      if (!current) return;
      setStatusUpdate(report.status || 'submitted');
      setOwner(report.assigned_to || '');
      setViewModal(report);
    }).catch(err => {
      if (current) setReviewError(err.message || 'Unable to load report.');
    });
    return () => { current = false; };
  }, [reportId]);

  function closeReport() {
    if (!saving) changeParam('report', '');
  }

  async function handleStatusUpdate() {
    setSaving(true);
    try {
      await api.updateIncident(viewModal.id, reviewPayload(viewModal, { status: statusUpdate, owner, note, internal }));
      changeParam('report', '');
      await load();
    } catch (err) {
      setReviewError(err.message || 'Unable to save this review.');
    } finally { setSaving(false); }
  }

  return (
    <div>
      <PageHeader title="Incidents" subtitle="Review and manage incident reports" />

      <div className="flex gap-2 mb-5 flex-wrap">
        {FILTERS.map(s => (
          <button key={s} aria-pressed={filter === s} onClick={() => { setPages([]); changeParam('status', s); }}
            className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${filter === s ? 'bg-gray-900 text-white shadow-sm' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
            {s ? s.replace(/_/g, ' ').charAt(0).toUpperCase() + s.replace(/_/g, ' ').slice(1) : 'All'}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-3 items-center mb-5 text-sm">
        <input type="search" className="input flex-1 min-w-48" maxLength={120}
          aria-label="Search incidents" placeholder="Guard, site, project, type or report ID"
          value={term} onChange={e => setTerm(e.target.value)} />
        <select className="input max-w-44" aria-label="Severity" value={severity}
          onChange={e => { setSeverity(e.target.value); setPages([]); }}>
          <option value="">All severities</option>
          {['Low', 'Medium', 'High', 'Critical'].map(s => <option key={s} value={s.toLowerCase()}>{s}</option>)}
        </select>
        <label className="inline-flex gap-2 items-center">
          <input type="checkbox" checked={mine} onChange={e => { setMine(e.target.checked); setPages([]); }} />
          Assigned to me
        </label>
      </div>

      {loading ? <LoadingState title="Loading incidents" detail="Fetching reports and review status." /> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        !incidents.length ? <EmptyState icon={FileText} title="No incidents found" /> : (
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>{['Guard', 'Type', 'Severity', 'Assignment', 'Reported', 'Reviewer', 'Status', ''].map(h => <th key={h} className="table-head">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {incidents.map(inc => (
                    <tr key={inc.id} className="hover:bg-gray-50/50 transition-colors">
                      <td className="table-cell">
                        <p className="text-gray-900 text-sm font-medium">{inc.user_name || inc.user_id || '—'}</p>
                      </td>
                      <td className="table-cell text-xs text-gray-500 capitalize">{inc.type?.replace(/_/g, ' ')}</td>
                      <td className="table-cell capitalize">{inc.severity || '—'}</td>
                      <td className="table-cell">{inc.project?.name || inc.site?.name || 'Unassigned'}</td>
                      <td className="table-cell text-xs text-gray-500">{inc.created_at ? format(parseISO(inc.created_at), 'MMM d, HH:mm') : '—'}</td>
                      <td className="table-cell">{inc.assigned_name || 'Unassigned'}</td>
                      <td className="table-cell"><Badge status={inc.status} /></td>
                      <td className="table-cell text-right">
                        <button onClick={() => changeParam('report', inc.id)} className="inline-flex items-center gap-2 text-blue-700 p-1.5"><Eye size={16} />Review</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {(pages.length > 0 || next) && (
        <nav aria-label="Incident pages" className="flex items-center justify-end gap-4 mt-4 text-sm">
          <button className="btn-secondary" disabled={loading || !pages.length} onClick={() => setPages(pages.slice(0, -1))}>Newer</button>
          Page {pages.length + 1}
          <button className="btn-secondary" disabled={loading || !next || !!loadError} onClick={() => setPages([...pages, next])}>Older</button>
        </nav>
      )}
      {reportId && (
        <Modal title="Incident Report" onClose={closeReport} size="lg">
          {!viewModal || viewModal.id !== reportId ? (
            reviewError ? <p role="alert">{reviewError}</p> : <LoadingState title="Loading report" detail="Retrieving the incident details." compact />
          ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div className="bg-gray-50 border border-gray-100 rounded-xl p-4">
                <p className="text-gray-500 text-xs mb-1 uppercase tracking-wider font-semibold">Guard</p>
                <p className="text-gray-900 font-bold">{viewModal.user_name || viewModal.user_id}</p>
              </div>
              <div className="bg-gray-50 border border-gray-100 rounded-xl p-4">
                <p className="text-gray-500 text-xs mb-1 uppercase tracking-wider font-semibold">Type</p>
                <p className="text-gray-900 font-bold capitalize">{viewModal.type?.replace(/_/g, ' ')}</p>
              </div>
              <div className="bg-gray-50 border border-gray-100 rounded-xl p-4">
                <p className="text-gray-500 text-xs mb-1 uppercase tracking-wider font-semibold">Reported</p>
                <p className="text-gray-900 font-medium">{viewModal.created_at ? format(parseISO(viewModal.created_at), 'MMM d yyyy, HH:mm') : '—'}</p>
              </div>
              <div className="bg-gray-50 border border-gray-100 rounded-xl p-4">
                <p className="text-gray-500 text-xs mb-1 uppercase tracking-wider font-semibold">Current Status</p>
                <div className="mt-1"><Badge status={viewModal.status} /></div>
              </div>
            </div>

            {viewModal.title && (
              <div>
                <p className="text-gray-500 text-xs mb-1 uppercase tracking-wider font-semibold">Title</p>
                <p className="text-gray-900 font-bold text-lg">{viewModal.title}</p>
              </div>
            )}

            {viewModal.description && (
              <div>
                <p className="text-gray-500 text-xs mb-2 uppercase tracking-wider font-semibold">Description</p>
                <p className="text-gray-700 text-sm leading-relaxed bg-gray-50 border border-gray-100 rounded-xl p-4 whitespace-pre-wrap">{viewModal.description}</p>
              </div>
            )}

            {viewModal.location_description && (
              <div>
                <p className="text-gray-500 text-xs mb-1 uppercase tracking-wider font-semibold">Location Details</p>
                <p className="text-gray-700 text-sm font-medium">{viewModal.location_description}</p>
              </div>
            )}

            {(viewModal.witness_name || viewModal.witness_contact) && (
              <div className="text-sm"><h3 className="font-semibold">Witness</h3>
                {[viewModal.witness_name, viewModal.witness_contact].filter(Boolean).join(' · ')}
              </div>
            )}
            <div className="text-sm">
              <h3 className="font-semibold">Report source</h3>
              {viewModal.attestation?.source === 'sos' ? 'Generated from an SOS alert' :
                viewModal.attestation?.statement && !viewModal.attestation.source ? (
                  <><p>{viewModal.attestation.statement}</p>
                    <p>{viewModal.attestation.user_name} · {new Date(viewModal.attestation.attested_at).toLocaleString()}</p></>
                ) : 'No verified certification on file'}
            </div>
            {viewModal.photo_ids?.length > 0 && (
              <div className="grid grid-cols-2 gap-3">
                {viewModal.photo_ids.map((id, i) => (
                  <PrivateImage key={id} src={api.incidentPhoto(viewModal.id, id)} label={`incident photo ${i + 1}`} />
                ))}
              </div>
            )}
            {viewModal.internal_history?.length > 0 && (
              <section className="text-sm space-y-2 break-words">
                <h3 className="font-semibold">Internal history</h3>
                {viewModal.internal_history.map(event => (
                  <div key={event.revision} className="rounded-xl bg-gray-50 p-3">
                    <p className="text-xs text-gray-600">{event.by}{event.ts && ' · ' + new Date(event.ts).toLocaleString()}</p>
                    {'assigned_to' in event && <p>{event.assigned_to ? 'Assigned to ' + event.assigned_name : 'Reviewer removed'}</p>}
                    {event.note && <p className="whitespace-pre-wrap">{event.note}</p>}
                  </div>
                ))}
              </section>
            )}
            {!viewModal.internal_history?.some(event => event.note) && viewModal.review_notes && <p className="text-sm">Internal notes · {viewModal.review_notes}</p>}
            {viewModal.audit_trail?.length > 0 && (
              <div>
                <p className="text-gray-500 text-xs mb-3 uppercase tracking-wider font-semibold">Timeline</p>
                <div className="space-y-3">
                  {viewModal.audit_trail.map((t, i) => (
                    <div key={i} className="flex gap-4 text-sm relative">
                      {i !== viewModal.audit_trail.length - 1 && <div className="absolute left-[3.5px] top-5 bottom-[-12px] w-px bg-gray-200" />}
                      <div className="w-2 h-2 rounded-full bg-gray-400 flex-shrink-0 mt-1.5 relative z-10" />
                      <div className="flex-1">
                        <span className="text-gray-600 text-xs">{t.by} · {t.ts ? format(parseISO(t.ts), 'MMM d yyyy, HH:mm') : ''}</span>
                        <p className="text-gray-900 font-medium">{t.status?.replace(/_/g, ' ')} {t.note && ' · ' + t.note}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="border-t border-gray-200 pt-6 mt-6">
              <label className="label mb-3" htmlFor="reviewer">Assigned reviewer</label>
              <select id="reviewer" className="input mb-4" value={owner} onChange={e => setOwner(e.target.value)}>
                <option value="">Unassigned</option>
                {viewModal.assigned_to && !viewModal.reviewers.some(r => r.id === viewModal.assigned_to) &&
                  <option disabled value={viewModal.assigned_to}>Previous reviewer unavailable</option>}
                {viewModal.reviewers.map(r => <option key={r.id} value={r.id}>{r.full_name || 'Manager'}</option>)}
              </select>
              <label className="label mb-2">Internal note
                <textarea className="input mt-1" value={internal} maxLength={2000} onChange={e => setInternal(e.target.value)} />
              </label>
              <p className="text-xs text-gray-600 mb-4">Only managers with access to this report can see internal notes.</p>
              <label className="label mb-2">Note visible to the reporting guard (optional)
                <textarea className="input mt-1" value={note} maxLength={2000} onChange={e => setNote(e.target.value)} />
              </label>
              {reviewError && <p role="alert" className="text-sm text-red-700">{reviewError}</p>}
              <label htmlFor="incident-status" className="label mb-2">Update Incident Status</label>
              <div className="flex gap-3">
                <select id="incident-status" className="input flex-1" value={statusUpdate} onChange={e => setStatusUpdate(e.target.value)}>
                  {STATUSES.map(s => <option key={s} value={s}>{s.replace(/_/g, ' ').charAt(0).toUpperCase() + s.replace(/_/g, ' ').slice(1)}</option>)}
                </select>
                <button onClick={handleStatusUpdate} disabled={saving || (statusUpdate === viewModal.status && !note.trim() && !internal.trim() && owner === (viewModal.assigned_to || ''))} className="btn-primary min-w-[120px]">
                  {saving ? 'Saving…' : 'Update'}
                </button>
              </div>
            </div>
          </div>
          )}
        </Modal>
      )}
    </div>
  );
}
