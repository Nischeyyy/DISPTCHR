import LoadingState from "../components/ui/loading-state";
import { useRef, useState } from 'react';
import { useDirectoryPage } from '../hooks/useRosterPage.js';
import RosterPages from '../components/RosterPages.jsx';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import Badge from '../components/Badge.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import Modal from '../components/Modal.jsx';
import { ArrowLeftRight, Check, X } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { canReviewSwap, sameOffer, DEFAULT_SWAP_FILTER, SWAP_FILTERS } from '../domain/shiftSwaps.js';

export default function ShiftSwaps() {
  const queue = useDirectoryPage(api.swaps, { status: DEFAULT_SWAP_FILTER }, 25, 30_000);
  const { data, params: { status: filter }, load, loading, loadError } = queue;
  const swaps = data?.swaps || [];
  const [decisionModal, setDecisionModal] = useState(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const pending = useRef(false);
  const changed = decisionModal && !sameOffer(decisionModal, swaps.find(s => s.id === decisionModal.id));

  async function decide(action) {
    if (pending.current || changed) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await api.swapDecision(decisionModal.id, action, reason.trim() || null, decisionModal.offer_id);
      setDecisionModal(null);
      setMessage(action === 'approve' ? 'Shift transferred to the volunteer.' : 'Swap rejected. The original guard keeps the shift.');
      await load();
    } catch (err) {
      setError(err.message || 'Unable to confirm this decision.');
      await load();
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <div>
      <PageHeader title="Shift Swaps" subtitle="Review swap requests from guards" />

      <div role="group" aria-label="Swap status" className="flex flex-wrap gap-2 mb-5">
        {SWAP_FILTERS.map(tab => (
          <button key={tab.value || 'all'} aria-pressed={filter === tab.value} onClick={() => { queue.change({ status: tab.value }); setMessage(''); }}
            className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${filter === tab.value ? 'bg-gray-900 text-white shadow-sm' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
            {tab.label}
          </button>
        ))}
      </div>

      {message && <p role="status" className="mb-4 text-sm text-gray-700">{message}</p>}
      {loading ? <LoadingState title="Loading shift swaps" detail="Checking outstanding requests." /> : loadError ? (
        <LoadFailure message={loadError} onRetry={load} />
      ) : (
        !swaps.length ? <EmptyState icon={ArrowLeftRight} title={filter === 'accepted' ? 'No swaps awaiting approval' : 'No matching swap requests'} /> : (
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>{['Requester', 'Volunteer', 'Shift', 'Requested', 'Status', 'Actions'].map(h => <th key={h} className="table-head">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {swaps.map(s => (
                    <tr key={s.id} className="hover:bg-gray-50/50 transition-colors">
                      <td className="table-cell">
                        <p className="text-gray-900 text-sm font-medium">{s.requester_name || s.requester_id?.slice(0,8)}</p>
                      </td>
                      <td className="table-cell text-sm text-gray-700">
                        {s.volunteer_id ? s.volunteer_name || s.volunteer_id?.slice(0,8) : <span className="text-gray-400 italic">None yet</span>}
                      </td>
                      <td className="table-cell text-xs text-gray-600 font-medium">
                        <p className="text-sm text-gray-900">{s.project_name || s.site_name || 'Location unavailable'}</p>
                        {s.start && s.end ? format(parseISO(s.start), 'MMM d, HH:mm') + ' – ' + format(parseISO(s.end), 'MMM d, HH:mm') : '—'}
                      </td>
                      <td className="table-cell text-xs text-gray-500">
                        {s.created_at ? format(parseISO(s.created_at), 'MMM d') : '—'}
                      </td>
                      <td className="table-cell"><Badge status={s.status} />
                        {s.manager_note && <p className="mt-1 max-w-56 break-words text-xs text-gray-600">{s.manager_note}</p>}
                      </td>
                      <td className="table-cell">
                        {canReviewSwap(s) && (
                          <button onClick={() => { setDecisionModal(s); setReason(''); setError(''); setMessage(''); }}
                            className="text-xs bg-gray-900 text-white hover:bg-gray-700 px-3 py-1.5 rounded-lg transition-colors font-medium">
                            Review
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {!loading && !loadError && <RosterPages {...queue} label="Swap pages" />}

      {decisionModal && (
        <Modal title="Review Swap Request" onClose={() => { if (!pending.current) setDecisionModal(null); }}>
          <div className="space-y-4">
            {(changed || error) && <p className="text-sm text-red-700" role="alert">
              {error || 'The offer changed or is no longer on this page. Close and review the current request.'}
            </p>}
            <div className="bg-gray-50 border border-gray-100 rounded-lg p-4 space-y-3 text-sm">
              <div>
                <p className="font-semibold">{decisionModal.project_name || decisionModal.site_name || 'Location unavailable'} · {decisionModal.role}</p>
                <p>{format(parseISO(decisionModal.start), 'MMM d, HH:mm')} – {format(parseISO(decisionModal.end), 'MMM d, HH:mm')}</p>
              </div>
              <div className="flex justify-between items-center"><span className="text-gray-500 font-medium">Requester</span><span className="text-gray-900 font-bold">{decisionModal.requester_name || decisionModal.requester_id}</span></div>
              <div className="flex justify-between items-center"><span className="text-gray-500 font-medium">Volunteer</span><span className="text-gray-900 font-bold">{decisionModal.volunteer_name || decisionModal.volunteer_id}</span></div>
              {decisionModal.reason && <div className="flex justify-between items-start pt-2 border-t border-gray-200 mt-2"><span className="text-gray-500 font-medium w-24">Reason</span><span className="min-w-0 break-words text-gray-700 italic text-right flex-1">{decisionModal.reason}</span></div>}
            </div>
            <div>
              <label className="label" htmlFor="swap-note">Note for both guards (optional)</label>
              <textarea id="swap-note" maxLength={500} disabled={saving || changed} className="input resize-none" rows={2} value={reason} onChange={e => setReason(e.target.value)} />
            </div>
            <div className="flex gap-3 pt-4">
              <button onClick={() => decide('reject')} disabled={saving || changed} className="btn-danger flex-1 flex items-center justify-center gap-2"><X size={16} /> Reject</button>
              <button onClick={() => decide('approve')} disabled={saving || changed} className="btn-primary flex-1 flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700"><Check size={16} /> Approve</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
