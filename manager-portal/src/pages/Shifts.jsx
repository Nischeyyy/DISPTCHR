import LoadingState from "../components/ui/loading-state";
import { ScheduleMap } from '@/components/ui/schedule-map';
import { useShiftPage } from '../hooks/useShiftPage.js';
import ShiftFilters from '../components/ShiftFilters.jsx';
import RosterPages from '../components/RosterPages.jsx';
import OrbitCta from '@/components/ui/orbit-cta';
import FloatingLabelInput from "@/components/ui/floating-label-input";
import { useState } from 'react';
import AssignmentFields from '../components/AssignmentFields.jsx';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import Modal from '../components/Modal.jsx';
import Badge from '../components/Badge.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Calendar, Plus, Trash2, Edit2, LockKeyhole } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { shiftInputTime, shiftPayload, shiftLocation } from '../domain/adminForms.js';

const EMPTY = { user_id: '', site_id: '', project_id: '', start: '', end: '', pay_rate: '', role: 'Security Guard', status: 'scheduled', notes: '' };

export default function Shifts() {
  const directory = useShiftPage();
  const [guardQuery, setGuardQuery] = useState('');
  const { shifts, sites, guards, projects, loading, loadError, load, search, duration, period } = directory;
  const [modal, setModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function openCreate(id, kind) {
    setGuardQuery('');
    setForm({ ...EMPTY, ...shiftLocation(id, kind, sites, projects) });
    setEditing(null); setError(''); setModal(true);
  }
  function openEdit(s) {
    setGuardQuery('');
    setForm({ user_id: s.user_id || '', site_id: s.site_id || '', project_id: s.project_id || '', start: shiftInputTime(s.start), end: shiftInputTime(s.end), pay_rate: s.pay_rate ?? '', role: s.role || 'Security Guard', status: s.status || 'scheduled', notes: s.notes || '' });
    setEditing(s); setError(''); setModal(true);
  }

  async function handleSave(e) {
    e.preventDefault();
    if (changed || needsReplacement || saving) return;
    setSaving(true); setError('');
    if (!form.site_id && !form.project_id) { setError('Select a permanent site or a temporary assignment.'); setSaving(false); return; }
    try {
      const payload = shiftPayload(form, editing);
      editing ? await api.updateShift(editing.id, payload) : await api.createShift(payload);
      setModal(false); await load();
    } catch (err) { setError(err.message); if (editing) await load(); } finally { setSaving(false); }
  }

  async function handleDelete(s) {
    if (!confirm(`Remove the shift on ${format(parseISO(s.start), 'MMM d, HH:mm')} for ${guardMap[s.user_id]?.full_name || 'this guard'}?`)) return;
    try { await api.deleteShift(s.id, s.instructions_revision ?? 0); await load(); } catch (err) { alert(err.message); await load(); }
  }

  const guardMap = Object.fromEntries([
    ...shifts.filter(s => s.user).map(s => [s.user_id, s.user]),
    ...guards.map(g => [g.id, g]),
  ]);
  const term = guardQuery.trim().toLowerCase();
  const reassign = editing?.coverage_action === 'reassign' || editing?.coverage_action === 'check_status';
  const needsReplacement = reassign && editing.user_id === form.user_id && form.status !== 'cancelled';
  const choices = guards.filter(g => !(reassign && g.id === editing.user_id) && (!term || g.id === form.user_id ||
    [g.full_name, g.employee_number, g.email].some(field => field?.toLowerCase().includes(term))));
  const siteMap  = Object.fromEntries(sites.map(s => [s.id, s]));
  const projectMap = Object.fromEntries(projects.map(p => [p.id, p]));
  const f = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }));

  const latest = editing && shifts.find(shift => shift.id === editing.id);
  const changed = editing && (!latest || latest.has_time_record || latest.coverage_action !== editing.coverage_action ||
    (latest.instructions_revision ?? 0) !== (editing.instructions_revision ?? 0));

  return (
    <div>
      <PageHeader title="Shifts" subtitle={directory.total == null ? 'Assigned shifts' : `${directory.total} assigned shifts`}
        action={<button className="btn-primary flex items-center gap-2" onClick={() => openCreate()}><Plus size={16} /> New Shift</button>} />

      {!loadError && (sites.length > 0 || projects.length > 0) && <ScheduleMap sites={sites} projects={projects}
        actionLabel="Schedule shift" onChoose={openCreate} />}
      <ShiftFilters directory={directory} />
      {loading ? <LoadingState title="Loading shifts" detail="Fetching the team schedule." /> : loadError ? (
        <LoadFailure message={loadError} onRetry={directory.retry} />
      ) : (
        !shifts.length && !search && !duration && period === 'all' ? (guards.length && (sites.length || projects.length)
          ? <OrbitCta title="Schedule your first shift" description="Choose a guard, their work location and their shift times." cta="Schedule shift" onAction={() => openCreate()} />
          : <EmptyState icon={Calendar} title="No shifts scheduled" subtitle="Scheduling requires a guard and an assigned site or project." />)
        : !shifts.length ? <EmptyState icon={Calendar} title={period === 'review' && !search && !duration
          ? 'No shifts need coverage review' : 'No matching shifts'} /> : (
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>{['Guard', 'Site', 'Project', 'Start', 'End', 'Role', 'Status', ''].map(h => <th key={h} className="table-head">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {shifts.map(s => (
                    <tr key={s.id} className="hover:bg-gray-50/50 transition-colors">
                      <td className="table-cell">
                        <div className="flex items-center gap-3">
                           <div className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center text-gray-600 font-medium text-xs flex-shrink-0">
                             {(guardMap[s.user_id]?.full_name || '?')[0].toUpperCase()}
                           </div>
                           <div>
                             <p className="text-gray-900 text-sm font-medium">{guardMap[s.user_id]?.full_name || s.user_id?.slice(0,8) || '—'}</p>
                             <p className="text-gray-500 text-xs">{guardMap[s.user_id]?.email}</p>
                           </div>
                        </div>
                      </td>
                      <td className="table-cell text-sm text-gray-900 font-medium">{siteMap[s.site_id]?.name || s.site?.name || '—'}</td>
                      <td className="table-cell text-sm text-gray-600">{projectMap[s.project_id]?.name || s.project?.name || '—'}</td>
                      <td className="table-cell text-xs text-gray-600">{s.start ? format(parseISO(s.start), 'MMM d, HH:mm') : '—'}</td>
                      <td className="table-cell text-xs text-gray-600">{s.end ? format(parseISO(s.end), 'MMM d, HH:mm') : '—'}</td>
                      <td className="table-cell text-xs text-gray-500 uppercase tracking-wide">{s.role}</td>
                      <td className="table-cell">
                        <Badge status={s.status} />
                        {s.coverage_action ? <p className="mt-1 text-xs font-medium text-amber-900">
                          Guard unavailable · {s.coverage_action === 'timeclock' ? 'Review in Timeclock' :
                            s.coverage_action === 'check_status' ? 'Check duty status' : 'Needs coverage'}
                        </p> : s.status === 'scheduled' && (
                          <p className="mt-1 text-xs text-gray-600">
                            {s.instructions_acknowledged ? 'Instructions acknowledged' : 'Awaiting acknowledgement'}
                          </p>
                        )}
                      </td>
                      <td className="table-cell text-right">
                        {s.has_time_record || s.coverage_action === 'timeclock' ? (
                          <span className="inline-flex items-center gap-1.5 text-xs text-gray-600">
                            <LockKeyhole size={14} aria-hidden="true" /> Time recorded
                          </span>
                        ) : <div className="flex gap-1 justify-end">
                          {s.coverage_action === 'reassign' ?
                            <button type="button" className="btn-secondary" onClick={() => openEdit(s)}>Reassign</button> :
                            <button aria-label={`Edit shift for ${guardMap[s.user_id]?.full_name || 'guard'}`} onClick={() => openEdit(s)} className="text-gray-400 hover:text-gray-900 p-1.5 rounded transition-colors"><Edit2 size={15} /></button>}
                          <button aria-label={`Remove shift for ${guardMap[s.user_id]?.full_name || 'guard'}`} onClick={() => handleDelete(s)} className="text-gray-400 hover:text-red-500 p-1.5 rounded transition-colors"><Trash2 size={15} /></button>
                        </div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {!loading && !loadError && <RosterPages {...directory} label="Shift pages" />}

      {modal && (
        <Modal title={editing ? 'Edit Shift' : 'New Shift'} onClose={() => setModal(false)}>
          <form onSubmit={handleSave} className="space-y-4">
            {changed ? <div role="alert" className="space-y-2 rounded-xl bg-gray-100 p-3 text-sm text-gray-800">
              {latest?.has_time_record ? 'Time was recorded for this shift. Review corrections in Timeclock.'
                : latest ? 'This shift changed while you were editing. Review the latest version before saving.'
                : 'This shift is no longer available.'}
              {latest && !latest.has_time_record && <button type="button" className="block font-semibold underline"
                onClick={() => openEdit(latest)}>Load latest version</button>}
            </div> : error && <p role="alert" className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <label htmlFor="shift-guard" className="label">Guard</label>
                {guards.length > 25 && <input type="search" className="input mb-2" aria-label="Filter guard choices"
                  placeholder="Search by name, email or employee number" value={guardQuery}
                  onChange={event => setGuardQuery(event.target.value)} />}
                {needsReplacement && <p className="mb-2 text-sm text-amber-900">The assigned guard is unavailable. Choose another guard or cancel the shift.</p>}
                <select id="shift-guard" className="input" value={form.user_id} onChange={f('user_id')} disabled={form.status === 'cancelled'} required>
                  {reassign && <option disabled value={editing.user_id}>{editing.user?.full_name || 'Guard'} · Unavailable</option>}
                  <option value="">{choices.length ? '— Select guard —' : 'No matching guards'}</option>
                  {choices.map(g => <option key={g.id} value={g.id}>{g.full_name} · {g.employee_number || g.email}</option>)}
                </select>
              </div>
              <AssignmentFields form={form} setForm={setForm} sites={sites} projects={projects} />
              <p className="col-span-2 text-xs text-gray-500">Times shown in {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
              <div><FloatingLabelInput label="Start" type="datetime-local" value={form.start} onChange={f('start')} required /></div>
              <div><FloatingLabelInput label="End" type="datetime-local" value={form.end} onChange={f('end')} required /></div>
              <div><FloatingLabelInput label="Role / Position" value={form.role} onChange={f('role')} /></div>
              <div>
                <label htmlFor="shift-status" className="label">Status</label>
                <select id="shift-status" className="input" value={form.status} onChange={e => {
                  const status = e.target.value;
                  setForm(p => ({ ...p, status, ...(status === 'cancelled' && { user_id: editing.user_id }) }));
                }} disabled={!editing}>
                  {['scheduled','active','completed','cancelled'].map(s => <option key={s}>{s}</option>)}
                </select>
              </div>
              <FloatingLabelInput label="Pay Rate ($/hr)" type="number" min="0" max="1000" step="0.01" value={form.pay_rate} onChange={f('pay_rate')} required />
              <div className="col-span-2"><label htmlFor="shift-notes" className="label">Notes</label><textarea id="shift-notes" className="input resize-none" rows={2} value={form.notes} onChange={f('notes')} /></div>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button type="button" className="btn-secondary" onClick={() => setModal(false)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={saving || Boolean(changed) || needsReplacement}>{saving ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
