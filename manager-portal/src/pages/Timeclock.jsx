import LoadingState from "../components/ui/loading-state";
import FloatingLabelInput from "@/components/ui/floating-label-input";
import { useCallback, useEffect, useRef, useState } from 'react';
import PrivateImage from '../components/PrivateImage.jsx';
import { adjustmentPayload, localMinute, timeclockQuery } from './timeEntry.js';
import { api } from '../api/client.js';
import { useAutoRefresh } from '../hooks/useAutoRefresh.js';
import PageHeader from '../components/PageHeader.jsx';
import TimeAdjustments from '../components/TimeAdjustments.jsx';
import Modal from '../components/Modal.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Clock, Edit2, Search } from 'lucide-react';
import { format, parseISO, differenceInMinutes } from 'date-fns';

export default function Timeclock() {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [state, setState] = useState('all');
  const [term, setTerm] = useState('');
  const [history, setHistory] = useState([]);
  const [next, setNext] = useState(null);
  const [adjustments, setAdjustments] = useState(null);
  const [editError, setEditError] = useState('');
  const request = useRef(0);
  const before = history[history.length - 1];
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

  const load = useCallback(async () => {
    const seq = ++request.current;
    try {
      const td = await api.timeclock(timeclockQuery(state, term, before));
      if (seq !== request.current) return;
      setNext(td.next_cursor);
      setEntries(td.entries || []);
      setLoadError('');
    } catch (reason) {
      if (seq !== request.current) return;
      setAdjustments(null);
      setPhotoEntry(null);
      setReview(null);
      setEditModal(null);
      setLoadError(reason.message || 'Unable to load timeclock entries.');
    } finally { if (seq === request.current) setLoading(false); }
  }, [state, term, before]);
  useEffect(() => {
    setLoading(true);
    load();
    return () => { request.current++; };
  }, [load]);
  useEffect(() => {
    if (term === search.trim()) return;
    const timer = setTimeout(() => { setHistory([]); setTerm(search.trim()); }, 250);
    return () => clearTimeout(timer);
  }, [term, search]);
  useAutoRefresh(() => { if (!saving && !loading) load(); }, 20_000);

  function openEdit(entry) {
    setForm({
      clock_in: localMinute(entry.clock_in),
      clock_out: localMinute(entry.clock_out),
      notes: '', hours: String(entry.hours_worked ?? ''), override: false,
    });
    setEditError('');
    setEditModal(entry);
  }

  async function handleSave(e) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setEditError('');
    try {
      await api.updateTimeclock(editModal.id, adjustmentPayload(editModal, form));
      setEditModal(null);
      await load();
    } catch (err) {
      setEditError(err.message || 'Unable to save this adjustment.');
      await load();
    } finally { setSaving(false); }
  }

  function duration(entry) {
    if (!entry.clock_in) return '—';
    const out = entry.clock_out ? parseISO(entry.clock_out) : new Date();
    const mins = differenceInMinutes(out, parseISO(entry.clock_in));
    const h = Math.floor(mins / 60); const m = mins % 60;
    return `${h}h ${m}m`;
  }

  return (
    <div>
      <PageHeader title="Timeclock" subtitle="Review worked hours before sending them to the Master Timesheet" />

      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div role="group" aria-label="Time entry status" className="flex flex-wrap gap-1 bg-gray-100 rounded-xl p-1">
          {[['all', 'All entries'], ['pending', 'Awaiting approval'], ['active', 'On duty'], ['approved', 'Approved']].map(([value, label]) =>
            <button key={value} type="button" aria-pressed={state === value}
              onClick={() => { setState(value); setHistory([]); }}
              className={'px-3 min-h-10 rounded-lg text-sm font-medium ' + (state === value ? 'bg-white shadow-sm text-gray-950' : 'text-gray-600 hover:text-black')}>
              {label}
            </button>)}
        </div>
        <div className="relative w-full sm:w-72">
          <Search size={16} aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
          <input type="search" value={search} maxLength={120} onChange={e => setSearch(e.target.value)}
            aria-label="Search time entries" className="input pl-9 rounded-xl" placeholder="Guard, site or project" />
        </div>
      </div>

      {loading ? <LoadingState title="Loading time records" detail="Getting clock-ins and clock-outs." /> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        !entries.length ? <EmptyState icon={Clock} title={before ? "No older entries" : term ? "No matching time entries" :
          state === 'pending' ? "No hours awaiting approval" : state === 'active' ? "Nobody on duty" :
          state === 'approved' ? "No approved hours" : "No timeclock entries"} /> : (
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>{['Guard', 'Site', 'Clock In', 'Clock Out', 'Elapsed', 'Worked hours', 'Actions'].map(h => <th key={h} className="table-head">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {entries.map(e => (
                    <tr key={e.id} className={`hover:bg-gray-50/50 transition-colors ${!e.clock_out ? 'bg-green-50/30' : ''}`}>
                      <td className="table-cell">
                        <p className="text-gray-900 text-sm font-medium">{e.user?.full_name || e.user_id || '—'}</p>
                        {e.manually_adjusted && <button type="button" onClick={() => setAdjustments(e)} className="text-xs text-gray-700 underline underline-offset-2 font-medium">Adjustment history</button>}
                      </td>
                      <td className="table-cell text-sm text-gray-600">{e.project?.name || e.site?.name || '—'}</td>
                      <td className="table-cell text-xs text-gray-600">{e.clock_in ? format(parseISO(e.clock_in), 'MMM d, HH:mm') : '—'}</td>
                      <td className="table-cell text-xs text-gray-600">{e.clock_out ? format(parseISO(e.clock_out), 'MMM d, HH:mm') : <span className="text-green-600 font-medium flex items-center gap-1"><div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse"/> Active</span>}</td>
                      <td className="table-cell text-xs font-mono font-medium text-gray-900">{duration(e)}</td>
                      <td className="table-cell"><span className="font-semibold tabular-nums">{e.hours_worked == null ? '—' : Number(e.hours_worked).toFixed(2) + ' h'}</span></td>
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

      {!loading && (before || next) && (
        <nav aria-label="Time entry pages" className="flex items-center justify-between gap-2 mt-4">
          <button disabled={!before} onClick={() => setHistory(history.slice(0, -1))} className="btn-secondary">Newer</button>
          <span className="text-sm text-gray-600">Page {history.length + 1}</span>
          <button disabled={!next || !!loadError} onClick={() => setHistory([...history, next])} className="btn-secondary">Older</button>
        </nav>
      )}
      {adjustments && <TimeAdjustments entry={adjustments} close={() => setAdjustments(null)} />}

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
          {!!review.breaks?.length && <p>{review.breaks.length} recorded break{review.breaks.length === 1 ? '' : 's'}</p>}
          {review.notes && <p className="break-words">Adjustment reason · {review.notes}</p>}
          <p>Approve <strong>{review.hours_worked} hours</strong> for the Master Timesheet? This locks the time entry. A director reviews any later correction.</p>
          {approvalError && <p role="alert" className="text-red-700">{approvalError}</p>}
          <div className="flex justify-end gap-2">
            <button disabled={saving} className="btn-secondary" onClick={() => setReview(null)}>Cancel</button>
            <button disabled={saving || !!approvalError} className="btn-primary" onClick={approve}>{saving ? 'Approving…' : 'Approve hours'}</button>
          </div>
        </div>
      </Modal>}
      {editModal && (
        <Modal title="Edit Time Entry" onClose={() => !saving && setEditModal(null)}>
          <form onSubmit={handleSave} className="space-y-4">
            <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-sm text-gray-600">
              Guard: <span className="text-gray-900 font-medium">{editModal.user?.full_name || editModal.user_id}</span>
            </div>
            <div>
              <FloatingLabelInput label="Clock In" disabled={form.override} type="datetime-local" value={form.clock_in} onChange={e => setForm(f => ({...f, clock_in: e.target.value}))} />
            </div>
            <div>
              <FloatingLabelInput label="Clock Out" disabled={form.override} type="datetime-local" value={form.clock_out} onChange={e => setForm(f => ({...f, clock_out: e.target.value}))} />
            </div>
            {editModal.clock_out && (
              <div>
                <label className="flex items-center gap-2 text-sm font-medium mb-2">
                  <input type="checkbox" checked={form.override} onChange={e => setForm(prev => ({ ...prev,
                    override: e.target.checked, clock_in: localMinute(editModal.clock_in), clock_out: localMinute(editModal.clock_out) }))} />
                  Adjust worked hours separately
                </label>
                {form.override && <FloatingLabelInput label="Worked hours" required type="number" min="0" max="24" step="0.01"
                  value={form.hours} onChange={e => setForm(prev => ({ ...prev, hours: e.target.value }))}
                  hint="Clock times and breaks will stay unchanged." />}
              </div>
            )}
            <div>
              <label htmlFor="adjustment-reason" className="label">Reason for adjustment</label>
              <textarea id="adjustment-reason" required maxLength={2000} className="input resize-none" rows={2}
                value={form.notes} onChange={e => setForm(f => ({...f, notes: e.target.value}))} />
              <p className="text-xs text-gray-600 mt-1">Guards can see time changes. This note stays internal.</p>
            </div>
            {editError && <p role="alert" className="text-sm text-red-700">{editError}</p>}
            <div className="flex justify-end gap-3 pt-2">
              <button type="button" disabled={saving} className="btn-secondary" onClick={() => setEditModal(null)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Adjustments'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
