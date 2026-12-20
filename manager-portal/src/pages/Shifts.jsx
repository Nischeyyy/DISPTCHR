import { ScheduleMap } from '@/components/ui/schedule-map';
import { RangeFilter } from '@/components/ui/dual-range-slider';
import OrbitCta from '@/components/ui/orbit-cta';
import FloatingLabelInput from "@/components/ui/floating-label-input";
import { useEffect, useState, useCallback } from 'react';
import AssignmentFields from '../components/AssignmentFields.jsx';
import { api } from '../api/client.js';
import { useAutoRefresh } from '../hooks/useAutoRefresh.js';
import PageHeader from '../components/PageHeader.jsx';
import Modal from '../components/Modal.jsx';
import Badge from '../components/Badge.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Calendar, Plus, Trash2, Edit2, Search, LockKeyhole } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { shiftInputTime, shiftPayload, shiftLocation } from '../domain/adminForms.js';

const EMPTY = { user_id: '', site_id: '', project_id: '', start: '', end: '', pay_rate: '', role: 'Security Guard', status: 'scheduled', notes: '' };

export default function Shifts() {
  const [duration, setDuration] = useState(null);
  const [shifts, setShifts] = useState([]);
  const [guards, setGuards] = useState([]);
  const [guardQuery, setGuardQuery] = useState('');
  const [sites, setSites] = useState([]);
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [loadError, setLoadError] = useState('');

  async function load() {
    try {
      const [sd, options] = await Promise.all([api.shifts(), api.schedulingOptions()]);
      setShifts(sd.shifts || []);
      setGuards(options.guards || []);
      setSites(options.sites || []);
      setProjects(options.projects || []);
      setLoadError('');
    } catch (reason) {
      setLoadError(reason.message || 'Unable to load shifts.');
    } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);
  useAutoRefresh(load, 30_000); // catch guard-claimed open shifts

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
    e.preventDefault(); setSaving(true); setError('');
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
  const choices = !term ? guards : guards.filter(g => g.id === form.user_id ||
    [g.full_name, g.employee_number, g.email].some(field => field?.toLowerCase().includes(term)));
  const siteMap  = Object.fromEntries(sites.map(s => [s.id, s]));
  const projectMap = Object.fromEntries(projects.map(p => [p.id, p]));
  const f = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }));

  const latest = editing && shifts.find(shift => shift.id === editing.id);
  const changed = editing && (!latest || latest.has_time_record ||
    (latest.instructions_revision ?? 0) !== (editing.instructions_revision ?? 0));

  const filtered = shifts.filter(s => {
    if (!inRange(s)) return false;
    const g = guardMap[s.user_id];
    const st = siteMap[s.site_id];
    const q = search.toLowerCase();
    const project = projectMap[s.project_id];
    return !search || (g?.full_name?.toLowerCase().includes(q) || st?.name?.toLowerCase().includes(q) || project?.name?.toLowerCase().includes(q));
  });

  function hours(s) { return (Date.parse(s.end) - Date.parse(s.start)) / 3600000; }
  const maxHours = shifts.reduce((upper,s) => Math.max(upper, Math.ceil(hours(s)) || 0), duration?.[1] || 0);
  function inRange(s) { return !duration || (hours(s) >= duration[0] && hours(s) <= duration[1]); }
  return (
    <div>
      <PageHeader title="Shifts" subtitle={`${shifts.length} scheduled`}
        action={<button className="btn-primary flex items-center gap-2" onClick={openCreate}><Plus size={16} /> New Shift</button>} />

      <div className="relative mb-5 w-full max-w-sm">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input value={search} onChange={e => setSearch(e.target.value)} className="input pl-9 rounded-full bg-white shadow-sm" placeholder="Search guards or sites…" />
      </div>

      {!loading && !loadError && <ScheduleMap sites={sites} projects={projects}
        actionLabel="Schedule shift" onChoose={openCreate} />}
      {!loading && !loadError && (shifts.length > 1 || duration) &&
        <RangeFilter label="Shift length" max={maxHours} step={0.25} format={v => v + ' h'}
          value={duration} onChange={setDuration} />}
      {loading ? <div className="text-gray-400 text-sm">Loading…</div> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        !shifts.length && !search && !duration ? (guards.length && (sites.length || projects.length)
          ? <OrbitCta title="Schedule your first shift" description="Choose a guard, their work location and their shift times." cta="Schedule shift" onAction={openCreate} />
          : <EmptyState icon={Calendar} title="No shifts scheduled" subtitle="Scheduling requires a guard and an assigned site or project." />)
        : !filtered.length ? <EmptyState icon={Calendar} title="No matching shifts" /> : (
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>{['Guard', 'Site', 'Project', 'Start', 'End', 'Role', 'Status', ''].map(h => <th key={h} className="table-head">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filtered.map(s => (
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
                        {s.status === 'scheduled' && (
                          <p className="mt-1 text-xs text-gray-600">
                            {s.instructions_acknowledged ? 'Instructions acknowledged' : 'Awaiting acknowledgement'}
                          </p>
                        )}
                      </td>
                      <td className="table-cell text-right">
                        {s.has_time_record ? (
                          <span className="inline-flex items-center gap-1.5 text-xs text-gray-600">
                            <LockKeyhole size={14} aria-hidden="true" /> Time recorded
                          </span>
                        ) : <div className="flex gap-1 justify-end">
                          <button aria-label={`Edit shift for ${guardMap[s.user_id]?.full_name || 'guard'}`} onClick={() => openEdit(s)} className="text-gray-400 hover:text-gray-900 p-1.5 rounded transition-colors"><Edit2 size={15} /></button>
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
                <select id="shift-guard" className="input" value={form.user_id} onChange={f('user_id')} required>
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
                <label className="label">Status</label>
                <select className="input" value={form.status} onChange={f('status')} disabled={!editing}>
                  {['scheduled','active','completed','cancelled'].map(s => <option key={s}>{s}</option>)}
                </select>
              </div>
              <FloatingLabelInput label="Pay Rate ($/hr)" type="number" min="0" max="1000" step="0.01" value={form.pay_rate} onChange={f('pay_rate')} required />
              <div className="col-span-2"><label htmlFor="shift-notes" className="label">Notes</label><textarea id="shift-notes" className="input resize-none" rows={2} value={form.notes} onChange={f('notes')} /></div>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button type="button" className="btn-secondary" onClick={() => setModal(false)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={saving || Boolean(changed)}>{saving ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
