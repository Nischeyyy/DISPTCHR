import LoadingState from "../components/ui/loading-state";
import { ScheduleMap } from '@/components/ui/schedule-map';
import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Building, CalendarRange, FileText, MapPin, Paperclip } from 'lucide-react';

function Attachments({ items = [] }) {
  if (!items.length) return null;
  return <div className="border-t border-gray-100 pt-3">
    <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gray-500"><Paperclip size={14} />Files</div>
    <div className="flex flex-wrap gap-2">{items.map(file => <a key={file.id} href={`/api/admin/site-attachments/${file.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs text-blue-700 hover:border-blue-300"><FileText size={13} />{file.file_name}</a>)}</div>
  </div>;
}

function addressText(record) {
  return [record.address, record.city, record.province, record.postal_code].filter(Boolean).join(', ');
}

export default function Sites() {
  const [sites, setSites] = useState([]);
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  async function load() {
    try {
      const data = await api.sites();
      setSites(data.sites || []);
      setProjects(data.projects || []);
      setLoadError('');
    } catch (reason) {
      setLoadError(reason.message || 'Unable to load assigned work locations.');
    } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  const assignmentType = value => ({ one_time: 'One-time', short_term: 'Short-term', recurring: 'Recurring' }[value] || 'Assignment');

  return <div>
    <PageHeader title="Sites & Assignments" subtitle={`${sites.length} permanent site${sites.length !== 1 ? 's' : ''} · ${projects.length} assignment${projects.length !== 1 ? 's' : ''}`} />
    <div className="mb-5 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-800">Ds Panel controls location and assignment access. You can schedule guards only for the records listed here.</div>

    {loading ? <LoadingState title="Loading sites and projects" detail="Retrieving your assigned locations." /> : loadError ? <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} /> : (!sites.length && !projects.length) ? <EmptyState icon={MapPin} title="No work locations assigned" subtitle="A director can assign sites or temporary assignments from Ds Panel." /> : <div className="space-y-7">
      <ScheduleMap sites={sites} projects={projects} />
      <section>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-500">Permanent sites</h2>
        {!sites.length ? <p className="text-sm text-gray-400">No permanent sites assigned.</p> : <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">{sites.map(site => <div key={site.id} className="card flex flex-col gap-4 hover:border-gray-300 transition-colors">
          <div className="flex items-start gap-3"><div className="w-10 h-10 rounded-lg bg-gray-50 border border-gray-100 flex items-center justify-center flex-shrink-0 text-gray-400"><Building size={20} /></div><div><p className="font-semibold text-gray-900 leading-tight">{site.name}</p>{site.client_name && <p className="text-xs text-gray-500 mt-0.5">{site.client_name}</p>}</div></div>
          <div className="text-sm text-gray-600 space-y-1.5">{site.address && <div className="flex items-start gap-2"><MapPin size={14} className="text-gray-400 mt-0.5 flex-shrink-0" /><p>{addressText(site)}</p></div>}{site.supervisor && <p className="text-xs text-gray-500 pl-6">Supervisor: {site.supervisor}{site.supervisor_phone ? ` · ${site.supervisor_phone}` : ''}</p>}</div>
          {site.instructions && <p className="text-xs text-gray-500 italic line-clamp-2">{site.instructions}</p>}
          <Attachments items={site.attachments} />
        </div>)}</div>}
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-500">Temporary & one-time assignments</h2>
        {!projects.length ? <p className="text-sm text-gray-400">No temporary assignments assigned.</p> : <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">{projects.map(project => <div key={project.id} className="card flex flex-col gap-4 hover:border-gray-300 transition-colors">
          <div className="flex items-start justify-between gap-3"><div className="flex items-start gap-3"><div className="w-10 h-10 rounded-lg bg-amber-50 border border-amber-100 flex items-center justify-center flex-shrink-0 text-amber-600"><CalendarRange size={20} /></div><div><p className="font-semibold text-gray-900 leading-tight">{project.name}</p><p className="text-xs text-gray-500 mt-0.5">{project.client_name || assignmentType(project.assignment_type)}{project.code ? ` · ${project.code}` : ''}</p></div></div><span className="badge bg-gray-100 text-gray-600">{project.status || 'planned'}</span></div>
          <div className="text-sm text-gray-600 space-y-1.5"><div className="flex items-start gap-2"><CalendarRange size={14} className="text-gray-400 mt-0.5" /><p>{project.start_date || 'Date pending'}{project.end_date && project.end_date !== project.start_date ? ` – ${project.end_date}` : ''}</p></div><div className="flex items-start gap-2"><MapPin size={14} className="text-gray-400 mt-0.5" /><p>{project.location_name ? `${project.location_name} · ` : ''}{addressText(project)}</p></div>{project.contact_name && <p className="text-xs text-gray-500 pl-6">Contact: {project.contact_name}{project.contact_phone ? ` · ${project.contact_phone}` : ''}</p>}</div>
          {project.instructions && <p className="text-xs text-gray-500 italic line-clamp-2">{project.instructions}</p>}
          <Attachments items={project.attachments} />
        </div>)}</div>}
      </section>
    </div>}
  </div>;
}
