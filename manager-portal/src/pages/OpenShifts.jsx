import LoadingState from "../components/ui/loading-state";
import { ScheduleMap } from '@/components/ui/schedule-map';
import { useShiftPage } from '../hooks/useShiftPage.js';
import ShiftFilters from '../components/ShiftFilters.jsx';
import RosterPages from '../components/RosterPages.jsx';
import OrbitCta from '@/components/ui/orbit-cta';
import ToggleSwitch from "@/components/ui/toggle-switch-glass";
import FloatingLabelInput from "@/components/ui/floating-label-input";
import { useState } from 'react';
import AssignmentFields from '../components/AssignmentFields.jsx';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import Modal from '../components/Modal.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Briefcase, Plus, Trash2, Users } from 'lucide-react';
import { format, isSameDay, parseISO } from 'date-fns';
import { openShiftPayload, shiftLocation } from '../domain/adminForms.js';

const EMPTY = { site_id: '', project_id: '', start: '', end: '', role: 'Security Guard', pay_rate: '', spots_available: 1, urgent: false };

export default function OpenShifts() {
  const directory = useShiftPage(true);
  const { shifts, sites, guards, projects, loading, loadError, load, search, duration, period } = directory;
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const openCreate = (id, kind) => {
    setForm({ ...EMPTY, ...shiftLocation(id, kind, sites, projects) });
    setError(''); setModal(true);
  };

  async function handleSave(e) {
    e.preventDefault();
    if (saving) return;
    setSaving(true); setError('');
    if (!form.site_id && !form.project_id) { setError('Select a permanent site or a temporary assignment.'); setSaving(false); return; }
    try {
      await api.createOpenShift(openShiftPayload(form));
      setModal(false); await load();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  async function handleDelete(id) {
    if (!confirm('Remove this open shift?')) return;
    try { await api.deleteOpenShift(id); } catch (err) { alert(err.message); }
    await load();
  }

  const siteMap = Object.fromEntries(sites.map(s => [s.id, s]));
  const projectMap = Object.fromEntries(projects.map(p => [p.id, p]));
  const guardMap = Object.fromEntries(guards.map(g => [g.id, g]));
  const f = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }));

  return (
    <div>
      <PageHeader title="Open Shifts" subtitle={directory.total == null ? 'Shift marketplace' : `${directory.total} postings`}
        action={<button className="btn-primary flex items-center gap-2" onClick={() => openCreate()}><Plus size={16} /> Post Shift</button>} />

      {!loadError && (sites.length > 0 || projects.length > 0) && <ScheduleMap sites={sites} projects={projects}
        actionLabel="Post shift" onChoose={openCreate} />}
      <ShiftFilters directory={directory} marketplace />
      {loading ? <LoadingState title="Loading open shifts" detail="Finding shifts that need coverage." /> : loadError ? (
        <LoadFailure message={loadError} onRetry={directory.retry} />
      ) : (
        !shifts.length && !search && !duration && period !== 'past' ? (sites.length || projects.length
          ? <OrbitCta title="Post an open shift" description="Choose a location and let guards claim available spots." cta="Create open shift" onAction={() => openCreate()} />
          : <EmptyState icon={Briefcase} title="No locations assigned" subtitle="Ask a director to assign a site or project before posting a shift." />)
        : !shifts.length ? <EmptyState icon={Briefcase} title="No matching postings" /> : (
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {shifts.map(s => (
              <div key={s.id} className="card space-y-4 hover:border-gray-300 transition-colors">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-semibold text-gray-900">{projectMap[s.project_id]?.name || s.project?.name || siteMap[s.site_id]?.name || s.site?.name || 'Unknown assignment'}</p>
                      {s.urgent && <span className="badge bg-red-100 text-red-700 border border-red-200">URGENT</span>}
                    </div>
                    <p className="text-xs text-gray-500 uppercase tracking-widest mt-1 font-mono">{s.role}</p>
                    {s.project_id && s.site_id && <p className="text-xs text-blue-600 mt-1">{siteMap[s.site_id]?.name || s.site?.name}</p>}
                  </div>
                  {!s.claimed_by?.length && !s.waitlist?.length && (
                    <button aria-label="Remove open shift" onClick={() => handleDelete(s.id)} className="text-gray-400 hover:text-red-500 p-1 rounded transition-colors bg-gray-50 hover:bg-red-50"><Trash2 size={16} /></button>
                  )}
                </div>
                <div className="text-sm space-y-1 text-gray-600 bg-gray-50 p-3 rounded-lg border border-gray-100">
                  <p className="font-medium text-gray-900">{s.start ? format(parseISO(s.start), 'MMM d, yyyy') : '—'}</p>
                  <p>{s.start ? format(parseISO(s.start), 'HH:mm') : '—'} → {s.end ? format(parseISO(s.end),
                    s.start && isSameDay(parseISO(s.start), parseISO(s.end)) ? 'HH:mm' : 'MMM d, yyyy · HH:mm') : '—'}</p>
                  {s.pay_rate != null && <p className="text-green-600 font-medium pt-1">${s.pay_rate}/hr</p>}
                </div>
                <div className="flex items-center gap-2 text-xs font-medium bg-blue-50 text-blue-700 px-3 py-1.5 rounded-full w-fit">
                  <Users size={14} />
                  <span>{s.claimed_by?.length || 0} / {s.spots_available || 1} claimed</span>
                  {s.waitlist?.length > 0 && <span>· {s.waitlist.length} waiting</span>}
                </div>
                {(s.claimed_by?.length > 0 || s.waitlist?.length > 0) && (
                  <p className="text-xs text-gray-600">This posting can only be removed once all claims and waitlist entries are cleared.</p>
                )}
                {s.claimed_by?.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-gray-100">
                    <p className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Claimed by</p>
                    {s.claimed_by.map(uid => (
                      <div key={uid} className="flex items-center gap-2 text-sm text-gray-700">
                        <div className="w-5 h-5 rounded-full bg-gray-200 flex items-center justify-center text-[10px] font-bold">
                           {(guardMap[uid]?.full_name || '?')[0].toUpperCase()}
                        </div>
                        {guardMap[uid]?.full_name || 'Guard unavailable'}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )
      )}

      {!loading && !loadError && <RosterPages {...directory} label="Shift pages" />}

      {modal && (
        <Modal title="Post Open Shift" onClose={() => setModal(false)}>
          <form onSubmit={handleSave} className="space-y-4">
            {error && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
            <div className="grid grid-cols-2 gap-4">
              <AssignmentFields form={form} setForm={setForm} sites={sites} projects={projects} />
              <p className="col-span-2 text-xs text-gray-500">Times shown in {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
              <div><FloatingLabelInput label="Start" type="datetime-local" value={form.start} onChange={f('start')} required /></div>
              <div><FloatingLabelInput label="End" type="datetime-local" value={form.end} onChange={f('end')} required /></div>
              <div><FloatingLabelInput label="Role" value={form.role} onChange={f('role')} maxLength={100} required /></div>
              <FloatingLabelInput label="Pay Rate ($/hr)" type="number" min="0" max="1000" step="0.01" value={form.pay_rate} onChange={f('pay_rate')} required />
              <div><FloatingLabelInput label="Available Spots" type="number" min={1} max={500} value={form.spots_available} onChange={f('spots_available')} required /></div>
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
