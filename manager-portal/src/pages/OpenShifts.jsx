import { ScheduleMap } from '@/components/ui/schedule-map';
import { RangeFilter } from '@/components/ui/dual-range-slider';
import OrbitCta from '@/components/ui/orbit-cta';
import ToggleSwitch from "@/components/ui/toggle-switch-glass";
import FloatingLabelInput from "@/components/ui/floating-label-input";
import { useEffect, useState } from 'react';
import AssignmentFields from '../components/AssignmentFields.jsx';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import Modal from '../components/Modal.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Briefcase, Plus, Trash2, Users } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { openShiftPayload, shiftLocation } from '../domain/adminForms.js';

const EMPTY = { site_id: '', project_id: '', start: '', end: '', role: 'Security Guard', pay_rate: '', spots_available: 1, urgent: false };

export default function OpenShifts() {
  const [duration, setDuration] = useState(null);
  const [shifts, setShifts] = useState([]);
  const [sites, setSites] = useState([]);
  const [projects, setProjects] = useState([]);
  const [guards, setGuards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');

  const openCreate = (id, kind) => {
    setForm({ ...EMPTY, ...shiftLocation(id, kind, sites, projects) });
    setError(''); setModal(true);
  };

  async function load() {
    try {
      const [sd, options] = await Promise.all([api.openShifts(), api.schedulingOptions()]);
      setShifts(sd.shifts || []);
      setSites(options.sites || []);
      setProjects(options.projects || []);
      setGuards(options.guards || []);
      setLoadError('');
    } catch (reason) {
      setLoadError(reason.message || 'Unable to load open shifts.');
    } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  async function handleSave(e) {
    e.preventDefault(); setSaving(true); setError('');
    if (!form.site_id && !form.project_id) { setError('Select a permanent site or a temporary assignment.'); setSaving(false); return; }
    try {
      await api.createOpenShift(openShiftPayload(form));
      setModal(false); await load();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  async function handleDelete(id) {
    if (!confirm('Remove this open shift?')) return;
    try { await api.deleteOpenShift(id); await load(); } catch (err) { alert(err.message); }
  }

  const siteMap = Object.fromEntries(sites.map(s => [s.id, s]));
  const projectMap = Object.fromEntries(projects.map(p => [p.id, p]));
  const guardMap = Object.fromEntries(guards.map(g => [g.id, g]));
  const f = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }));

  function hours(s) { return (Date.parse(s.end) - Date.parse(s.start)) / 3600000; }
  const maxHours = shifts.reduce((upper,s) => Math.max(upper, Math.ceil(hours(s)) || 0), duration?.[1] || 0);
  function inRange(s) { return !duration || (hours(s) >= duration[0] && hours(s) <= duration[1]); }
  return (
    <div>
      <PageHeader title="Open Shifts" subtitle="Marketplace for available shifts"
        action={<button className="btn-primary flex items-center gap-2" onClick={openCreate}><Plus size={16} /> Post Shift</button>} />

      {!loading && !loadError && <ScheduleMap sites={sites} projects={projects}
        actionLabel="Post shift" onChoose={openCreate} />}
      {!loading && !loadError && (shifts.length > 1 || duration) &&
        <RangeFilter label="Shift length" max={maxHours} step={0.25} format={v => v + ' h'}
          value={duration} onChange={setDuration} />}
      {loading ? <div className="text-gray-400 text-sm">Loading…</div> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        !shifts.length && !duration ? (sites.length || projects.length
          ? <OrbitCta title="Post an open shift" description="Choose a location and let guards claim available spots." cta="Create open shift" onAction={openCreate} />
          : <EmptyState icon={Briefcase} title="No locations assigned" subtitle="Ask a director to assign a site or project before posting a shift." />)
        : !shifts.some(inRange) ? <EmptyState icon={Briefcase} title="No open shifts in this range" /> : (
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {shifts.filter(inRange).map(s => (
              <div key={s.id} className="card space-y-4 hover:border-gray-300 transition-colors">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-semibold text-gray-900">{projectMap[s.project_id]?.name || s.project?.name || siteMap[s.site_id]?.name || s.site?.name || 'Unknown assignment'}</p>
                      {s.urgent && <span className="badge bg-red-100 text-red-700 border border-red-200">URGENT</span>}
                    </div>
                    <p className="text-xs text-gray-500 uppercase tracking-widest mt-1 font-mono">{s.role}</p>
                    {(projectMap[s.project_id]?.name || s.project?.name) && <p className="text-xs text-blue-600 mt-1">{projectMap[s.project_id]?.name || s.project?.name}</p>}
                  </div>
                  <button onClick={() => handleDelete(s.id)} className="text-gray-400 hover:text-red-500 p-1 rounded transition-colors bg-gray-50 hover:bg-red-50"><Trash2 size={16} /></button>
                </div>
                <div className="text-sm space-y-1 text-gray-600 bg-gray-50 p-3 rounded-lg border border-gray-100">
                  <p className="font-medium text-gray-900">{s.start ? format(parseISO(s.start), 'MMM d, yyyy') : '—'}</p>
                  <p>{s.start ? format(parseISO(s.start), 'HH:mm') : '—'} → {s.end ? format(parseISO(s.end), 'HH:mm') : '—'}</p>
                  {s.pay_rate && <p className="text-green-600 font-medium pt-1">${s.pay_rate}/hr</p>}
                </div>
                <div className="flex items-center gap-2 text-xs font-medium bg-blue-50 text-blue-700 px-3 py-1.5 rounded-full w-fit">
                  <Users size={14} />
                  <span>{s.claimed_by?.length || 0} / {s.spots_available || 1} claimed</span>
                </div>
                {s.claimed_by?.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-gray-100">
                    <p className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Claimed by</p>
                    {s.claimed_by.map(uid => (
                      <div key={uid} className="flex items-center gap-2 text-sm text-gray-700">
                        <div className="w-5 h-5 rounded-full bg-gray-200 flex items-center justify-center text-[10px] font-bold">
                           {(guardMap[uid]?.full_name || '?')[0].toUpperCase()}
                        </div>
                        {guardMap[uid]?.full_name || uid}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )
      )}

      {modal && (
        <Modal title="Post Open Shift" onClose={() => setModal(false)}>
          <form onSubmit={handleSave} className="space-y-4">
            {error && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
            <div className="grid grid-cols-2 gap-4">
              <AssignmentFields form={form} setForm={setForm} sites={sites} projects={projects} />
              <p className="col-span-2 text-xs text-gray-500">Times shown in {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
              <div><FloatingLabelInput label="Start" type="datetime-local" value={form.start} onChange={f('start')} required /></div>
              <div><FloatingLabelInput label="End" type="datetime-local" value={form.end} onChange={f('end')} required /></div>
              <div><FloatingLabelInput label="Role" value={form.role} onChange={f('role')} /></div>
              <FloatingLabelInput label="Pay Rate ($/hr)" type="number" min="0" max="1000" step="0.01" value={form.pay_rate} onChange={f('pay_rate')} required />
              <div><FloatingLabelInput label="Available Spots" type="number" min={1} value={form.spots_available} onChange={f('spots_available')} /></div>
              <label className="col-span-2 flex items-center gap-2 text-sm font-medium text-gray-700">
                <ToggleSwitch label="Mark as urgent" size="sm" isActive={form.urgent} onChange={urgent => setForm(p => ({ ...p, urgent }))} /> Mark as urgent
              </label>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button type="button" className="btn-secondary" onClick={() => setModal(false)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Posting…' : 'Post Shift'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
