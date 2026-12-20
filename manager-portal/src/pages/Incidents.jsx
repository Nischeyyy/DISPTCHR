import { useEffect, useState } from 'react';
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

const STATUSES = ['submitted', 'open', 'under_review', 'escalated', 'resolved', 'closed'];

export default function Incidents() {
  const [incidents, setIncidents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [viewModal, setViewModal] = useState(null);
  const [statusUpdate, setStatusUpdate] = useState('');
  const [note, setNote] = useState('');
  const [reviewError, setReviewError] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');

  async function load() {
    try {
      const id = await api.incidents(filter ? `?status=${filter}` : '');
      setIncidents(id.incidents || []);
      setLoadError('');
    } catch (reason) {
      setViewModal(null);
      setLoadError(reason.message || 'Unable to load incidents.');
    } finally { setLoading(false); }
  }
  useEffect(() => { setLoading(true); load(); }, [filter]);
  useAutoRefresh(load, 30_000); // guards file incidents in real time

  function openView(inc) {
    setNote('');
    setReviewError('');
    setStatusUpdate(inc.status || 'submitted');
    setViewModal(inc);
  }

  async function handleStatusUpdate() {
    setSaving(true);
    try {
      await api.updateIncident(viewModal.id, {
        status: statusUpdate, note: note.trim() || undefined, expected_revision: viewModal.revision ?? 0,
      });
      setViewModal(null);
      await load();
    } catch (err) {
      setReviewError(err.message);
      await load();
    } finally { setSaving(false); }
  }

  return (
    <div>
      <PageHeader title="Incidents" subtitle="Review and manage incident reports" />

      <div className="flex gap-2 mb-5 flex-wrap">
        {['', ...STATUSES].map(s => (
          <button key={s} aria-pressed={filter === s} onClick={() => setFilter(s)}
            className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${filter === s ? 'bg-gray-900 text-white shadow-sm' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
            {s ? s.replace(/_/g, ' ').charAt(0).toUpperCase() + s.replace(/_/g, ' ').slice(1) : 'All'}
          </button>
        ))}
      </div>

      {loading ? <div className="text-gray-600 text-sm" role="status">Loading…</div> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        !incidents.length ? <EmptyState icon={FileText} title="No incidents found" /> : (
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>{['Guard', 'Type', 'Severity', 'Assignment', 'Reported', 'Status', ''].map(h => <th key={h} className="table-head">{h}</th>)}</tr>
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
                      <td className="table-cell"><Badge status={inc.status} /></td>
                      <td className="table-cell text-right">
                        <button onClick={() => openView(inc)} className="inline-flex items-center gap-2 text-blue-700 p-1.5"><Eye size={16} />Review</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {viewModal && (
        <Modal title="Incident Report" onClose={() => setViewModal(null)} size="lg">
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
            {viewModal.review_notes && <p className="text-sm">Internal notes · {viewModal.review_notes}</p>}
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
              <label className="label mb-2">Note visible to the reporting guard (optional)
                <textarea className="input mt-1" value={note} maxLength={2000} onChange={e => setNote(e.target.value)} />
              </label>
              {reviewError && <p role="alert" className="text-sm text-red-700">{reviewError}</p>}
              <label htmlFor="incident-status" className="label mb-2">Update Incident Status</label>
              <div className="flex gap-3">
                <select id="incident-status" className="input flex-1" value={statusUpdate} onChange={e => setStatusUpdate(e.target.value)}>
                  {STATUSES.map(s => <option key={s} value={s}>{s.replace(/_/g, ' ').charAt(0).toUpperCase() + s.replace(/_/g, ' ').slice(1)}</option>)}
                </select>
                <button onClick={handleStatusUpdate} disabled={saving || (statusUpdate === viewModal.status && !note.trim())} className="btn-primary min-w-[120px]">
                  {saving ? 'Saving…' : 'Update'}
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
