import FloatingLabelInput from "@/components/ui/floating-label-input";
import { useEffect, useState } from 'react';
import PrivateImage from '../components/PrivateImage.jsx';
import { localMinute, timeEntryChanges } from './timeEntry.js';
import { api } from '../api/client.js';
import { useAutoRefresh } from '../hooks/useAutoRefresh.js';
import PageHeader from '../components/PageHeader.jsx';
import Badge from '../components/Badge.jsx';
import Modal from '../components/Modal.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Clock, Edit2, Search } from 'lucide-react';
import { format, parseISO, differenceInMinutes } from 'date-fns';

export default function Timeclock() {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [editModal, setEditModal] = useState(null);
  const [photoEntry, setPhotoEntry] = useState(null);
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState(null);
  const [approvalError, setApprovalError] = useState('');

  async function approve() {
    setSaving(true);
    try {
      await api.approveTimeclock(review.id, review.revision ?? 0);
      setReview(null);
    } catch (error) {
      setApprovalError(error.message || 'Unable to approve this shift.');
    } finally {
      setSaving(false);
      await load();
    }
  }
  const [loadError, setLoadError] = useState('');

  async function load() {
    try {
      const td = await api.timeclock();
      setEntries(td.entries || []);
      setLoadError('');
    } catch (reason) {
      setPhotoEntry(null);
      setReview(null);
      setEditModal(null);
      setLoadError(reason.message || 'Unable to load timeclock entries.');
    } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);
  useAutoRefresh(load, 20_000); // timeclock changes as guards clock in/out

  function openEdit(entry) {
    setForm({
      clock_in: localMinute(entry.clock_in),
      clock_out: localMinute(entry.clock_out),
      notes: entry.notes || '',
    });
    setEditModal(entry);
  }

  async function handleSave(e) {
    e.preventDefault(); setSaving(true);
    try {
      const body = timeEntryChanges(editModal, form);
      if (!Object.keys(body).length) { setEditModal(null); return; }
      await api.updateTimeclock(editModal.id, { ...body, expected_revision: editModal.revision ?? 0 });
      setEditModal(null); await load();
    } catch (err) { alert(err.message); await load(); } finally { setSaving(false); }
  }

  function duration(entry) {
    if (!entry.clock_in) return '—';
    const out = entry.clock_out ? parseISO(entry.clock_out) : new Date();
    const mins = differenceInMinutes(out, parseISO(entry.clock_in));
    const h = Math.floor(mins / 60); const m = mins % 60;
    return `${h}h ${m}m`;
  }

  const filtered = entries.filter(e => {
    const g = e.user;
    return !search || `${g?.full_name} ${g?.email}`.toLowerCase().includes(search.toLowerCase());
  });

  return (
    <div>
      <PageHeader title="Timeclock" subtitle="Review and correct time entries" />

      <div className="relative mb-5 w-80">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input value={search} onChange={e => setSearch(e.target.value)} className="input pl-9 rounded-full shadow-sm" placeholder="Search by guard name…" />
      </div>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        !filtered.length ? <EmptyState icon={Clock} title="No timeclock entries" /> : (
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>{['Guard', 'Site', 'Clock In', 'Clock Out', 'Duration', 'Status', ''].map(h => <th key={h} className="table-head">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filtered.map(e => (
                    <tr key={e.id} className={`hover:bg-gray-50/50 transition-colors ${!e.clock_out ? 'bg-green-50/30' : ''}`}>
                      <td className="table-cell">
                        <p className="text-gray-900 text-sm font-medium">{e.user?.full_name || e.user_id || '—'}</p>
                        {e.manually_adjusted && <span className="text-xs text-orange-600 font-medium">Adjusted manually</span>}
                      </td>
                      <td className="table-cell text-sm text-gray-600">{e.project?.name || e.site?.name || '—'}</td>
                      <td className="table-cell text-xs text-gray-600">{e.clock_in ? format(parseISO(e.clock_in), 'MMM d, HH:mm') : '—'}</td>
                      <td className="table-cell text-xs text-gray-600">{e.clock_out ? format(parseISO(e.clock_out), 'MMM d, HH:mm') : <span className="text-green-600 font-medium flex items-center gap-1"><div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse"/> Active</span>}</td>
                      <td className="table-cell text-xs font-mono font-medium text-gray-900">{duration(e)}</td>
                      <td className="table-cell"><Badge status={e.clock_out ? 'clocked_out' : 'clocked_in'} /></td>
                      <td className="table-cell text-right">
                        {!!e.selfie_captures?.length && <button onClick={() => setPhotoEntry(e)} className="text-blue-700 underline mr-3">Selfies ({e.selfie_captures.length})</button>}
                        {e.master_approved_at ? <span className="text-xs font-medium">Approved</span> : <>
                          {e.clock_out && e.hours_worked != null && <button className="btn-secondary" disabled={saving}
                            onClick={() => { setApprovalError(''); setReview(e); }}>Approve · {e.hours_worked} h</button>}
                          <button aria-label="Edit time entry" onClick={() => openEdit(e)} className="text-gray-500 hover:text-gray-900 p-1.5 rounded transition-colors"><Edit2 size={15} /></button>
                        </>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {photoEntry && (
        <Modal title={`Selfies · ${photoEntry.user?.full_name || photoEntry.user_id}`} onClose={() => setPhotoEntry(null)}>
          <div className="grid grid-cols-2 gap-3">
            {photoEntry.selfie_captures.map(capture => (
              <PrivateImage key={capture} src={api.selfie(photoEntry.id, capture)} label={`${capture} selfie`} />
            ))}
          </div>
        </Modal>
      )}

      {review && <Modal title="Approve worked hours" onClose={() => !saving && setReview(null)}>
        <div className="space-y-4 text-sm">
          <p className="font-semibold">{review.user?.full_name} · {review.project?.name || review.site?.name}</p>
          <p>{format(parseISO(review.clock_in), 'MMM d, yyyy HH:mm')} – {format(parseISO(review.clock_out), 'MMM d, yyyy HH:mm')}</p>
          <p>Approve <strong>{review.hours_worked} hours</strong> for the Master Timesheet? This locks the time entry. A director reviews any later correction.</p>
          {approvalError && <p role="alert" className="text-red-700">{approvalError}</p>}
          <div className="flex justify-end gap-2">
            <button disabled={saving} className="btn-secondary" onClick={() => setReview(null)}>Cancel</button>
            <button disabled={saving || !!approvalError} className="btn-primary" onClick={approve}>{saving ? 'Approving…' : 'Approve hours'}</button>
          </div>
        </div>
      </Modal>}
      {editModal && (
        <Modal title="Edit Time Entry" onClose={() => setEditModal(null)}>
          <form onSubmit={handleSave} className="space-y-4">
            <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-sm text-gray-600">
              Guard: <span className="text-gray-900 font-medium">{editModal.user?.full_name || editModal.user_id}</span>
            </div>
            <div>
              <FloatingLabelInput label="Clock In" type="datetime-local" value={form.clock_in} onChange={e => setForm(f => ({...f, clock_in: e.target.value}))} />
            </div>
            <div>
              <FloatingLabelInput label="Clock Out" type="datetime-local" value={form.clock_out} onChange={e => setForm(f => ({...f, clock_out: e.target.value}))} />
            </div>
            <div>
              <label className="label">Notes (Reason for adjustment)</label>
              <textarea className="input resize-none" rows={2} value={form.notes} onChange={e => setForm(f => ({...f, notes: e.target.value}))} placeholder="E.g. Forgot to clock out" />
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button type="button" className="btn-secondary" onClick={() => setEditModal(null)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Adjustments'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
