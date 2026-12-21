import LoadingState from "../components/ui/loading-state";
import { Link, useSearchParams } from 'react-router-dom';
import Community from './Community.jsx';
import OrbitCta from '@/components/ui/orbit-cta';
import PlanRadioCards from '@/components/ui/plan-radio-cards';
import FloatingLabelInput from "@/components/ui/floating-label-input";
import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import Modal from '../components/Modal.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { RefreshCw, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { announcementPayload } from '../domain/adminForms.js';

const EMPTY = { title: '', body: '', severity: 'info', site_id: '' };

export default function Announcements() {
  const [params] = useSearchParams();
  const community = params.get("view") === "community";
  return <>
    <nav aria-label="Staff messages" className="mb-5 flex flex-wrap gap-1 rounded-xl bg-gray-100 p-1 w-fit text-sm font-medium">
      {[[false, "Announcements"], [true, "Community"]].map(([selected, text]) =>
        <Link key={text} to={selected ? "?view=community" : "?view=announcements"}
          aria-current={community === selected ? "page" : undefined}
          className={`rounded-lg px-3 py-2 ${community === selected ? "bg-white text-gray-950 shadow-sm" : "text-gray-600 hover:text-black"}`}>{text}</Link>)}
    </nav>
    {community ? <Community /> : <Broadcasts />}
  </>;
}

function Broadcasts() {
  const [announcements, setAnnouncements] = useState([]);
  const [sites, setSites] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(null); // announcement object to delete
  const [deleting, setDeleting] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [history, setHistory] = useState([]);
  const [next, setNext] = useState(null);
  const sequence = useRef(0);
  const openCreate = () => { setForm({ ...EMPTY, request_id: crypto.randomUUID() }); setError(''); setModal(true); };

  async function load(page = []) {
    const request = ++sequence.current;
    setLoading(true);
    try {
      const [ad, sd] = await Promise.all([api.announcements(page[page.length - 1]), api.announcementSites()]);
      if (request !== sequence.current) return;
      setNext(ad.next_cursor);
      setHistory(page);
      setAnnouncements(ad.announcements || []);
      setSites(sd.sites || []);
      setLoadError('');
    } catch (reason) {
      if (request !== sequence.current) return;
      setLoadError(reason.message || 'Unable to load announcements.');
    } finally { if (request === sequence.current) setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  async function handleSave(e) {
    e.preventDefault(); if (saving) return; setSaving(true); setError('');
    try {
      await api.createAnnouncement(announcementPayload(form));
      setModal(false); await load();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  async function confirmAndDelete() {
    if (!confirmDelete) return;
    setDeleting(true);
    try {
      await api.deleteAnnouncement(confirmDelete.id);
      setConfirmDelete(null);
      await load();
    } catch (err) { alert(err.message); } finally { setDeleting(false); }
  }

  const siteMap = Object.fromEntries(sites.map(s => [s.id, s]));
  const f = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }));

  const severityBg = { critical: 'border-red-200 bg-red-50', warning: 'border-orange-200 bg-orange-50', info: 'border-gray-200 bg-white' };

  return (
    <div>
      <PageHeader title="Announcements" subtitle="Broadcast messages to guards"
        action={<div className="flex items-center gap-2">
          <button className="btn-secondary" title="Refresh acknowledgements" aria-label="Refresh acknowledgements" disabled={loading} onClick={() => load(history)}><RefreshCw size={16}/></button>
          <button className="btn-primary flex items-center gap-2" onClick={openCreate}><Plus size={16} /> New Announcement</button></div>} />

      {loading ? <LoadingState title="Loading announcements" detail="Checking for company updates." /> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        !announcements.length && !history.length ? <OrbitCta category="messages" title="Post your first announcement" description="Share an update with all guards or choose a site." cta="Write message" onAction={openCreate} /> : (
          <div className="space-y-4">
            {announcements.map(ann => (
              <div key={ann.id} className={`card ${severityBg[ann.severity] || severityBg.info} shadow-sm transition-all hover:shadow-md`}>
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-3 mb-2 flex-wrap">
                      <h3 className="font-bold text-gray-900 text-lg break-words">{ann.title}</h3>
                      {ann.severity && ann.severity !== 'info' && (
                        <span className={`badge ${ann.severity === 'critical' ? 'bg-red-100 text-red-700 border border-red-200' : 'bg-orange-100 text-orange-700 border border-orange-200'}`}>
                          {ann.severity.toUpperCase()}
                        </span>
                      )}
                      {ann.site_id && <span className="badge bg-blue-100 text-blue-700 border border-blue-200">{siteMap[ann.site_id]?.name || 'Site-specific'}</span>}
                    </div>
                    <p className="text-gray-700 text-sm leading-relaxed mb-4 whitespace-pre-wrap break-words">{ann.body}</p>
                    <div className="flex items-center gap-2 flex-wrap text-xs text-gray-600 font-medium">
                      <span className="font-semibold text-gray-900">{ann.read_count}{ann.total_guards != null && ' of ' + ann.total_guards} acknowledged</span>
                      <span>·</span>
                      <span>By {ann.posted_by}</span>
                      <span>·</span>
                      <span>{ann.posted_at ? format(parseISO(ann.posted_at), 'MMM d yyyy, HH:mm') : '—'}</span>
                    </div>
                  </div>
                  <button onClick={() => setConfirmDelete(ann)} className="text-gray-400 hover:text-red-500 p-2 rounded hover:bg-gray-100 transition-colors flex-shrink-0" title="Delete announcement">
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            ))}
            {!announcements.length && <p>No older announcements</p>}
            {(history.length > 0 || next) && (
              <nav aria-label="Announcement pages" className="flex items-center justify-between gap-3">
                <button className="btn-secondary" disabled={!history.length} onClick={() => load(history.slice(0, -1))}>Newer</button>
                <span className="text-sm text-gray-600">Page {history.length + 1}</span>
                <button className="btn-secondary" disabled={!next} onClick={() => load([...history, next])}>Older</button>
              </nav>
            )}
          </div>
        )
      )}

      {confirmDelete && (
        <Modal title="Delete Announcement" onClose={() => !deleting && setConfirmDelete(null)}>
          <div className="space-y-5">
            <div className="flex gap-4 items-start">
              <div className="w-11 h-11 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0">
                <AlertTriangle size={22} className="text-red-600" />
              </div>
              <div>
                <p className="text-gray-900 font-semibold text-sm mb-1">
                  Are you sure you want to delete this announcement?
                </p>
                <p className="text-gray-500 text-sm leading-relaxed">
                  <span className="font-medium text-gray-700">"{confirmDelete.title}"</span> will be removed from the app. Messages already sent by email cannot be recalled.
                  <span className="block mt-1 font-semibold text-red-600">This cannot be undone.</span>
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-3 pt-2 border-t border-gray-100">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setConfirmDelete(null)}
                disabled={deleting}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmAndDelete}
                disabled={deleting}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
              >
                {deleting ? 'Deleting…' : 'Yes, delete permanently'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {modal && (
        <Modal title="New Announcement" onClose={() => setModal(false)}>
          <form onSubmit={handleSave} className="space-y-4">
            {error && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
            <div>
              <FloatingLabelInput label="Title" value={form.title} onChange={f('title')} required hint="e.g. Holiday schedule update" />
            </div>
            <div>
              <label className="label" htmlFor="announcement-body">Message</label>
              <textarea id="announcement-body" className="input resize-none" rows={4} value={form.body} onChange={f('body')} required placeholder="Write your message here…" />
            </div>
            <div className="grid gap-4">
              <PlanRadioCards label="Priority" value={form.severity}
                onChange={severity => setForm(prev => ({ ...prev, severity }))}
                options={[
                  {value: 'info', name: 'Normal', description: 'Routine updates and reminders.'},
                  {value: 'warning', name: 'High', description: 'Changes that need attention soon.'},
                  {value: 'critical', name: 'Urgent', description: 'Time-sensitive instructions for guards.'},
                ]} />
              <div>
                <label className="label" htmlFor="announcement-site">Target site (optional)</label>
                <select id="announcement-site" className="input" value={form.site_id} onChange={f('site_id')}>
                  <option value="">All guards (Global)</option>
                  {sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <p className="mt-2 text-xs text-gray-600">{form.site_id
                  ? 'Only guards with active or upcoming shifts at this site within your assignments will receive this.'
                  : 'Every enabled guard account will receive this announcement.'}</p>
              </div>
            </div>
            <div className="flex justify-end gap-3 pt-4 border-t border-gray-100 mt-2">
              <button type="button" className="btn-secondary" onClick={() => setModal(false)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Posting…' : 'Post Announcement'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
