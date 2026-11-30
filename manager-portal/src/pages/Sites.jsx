import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Building, FolderKanban, MapPin } from 'lucide-react';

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
      setLoadError(reason.message || 'Unable to load assigned sites.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const projectsBySite = useMemo(() => projects.reduce((result, project) => {
    (result[project.site_id] ||= []).push(project);
    return result;
  }, {}), [projects]);

  return (
    <div>
      <PageHeader
        title="Sites & Projects"
        subtitle={`${sites.length} assigned site${sites.length !== 1 ? 's' : ''} · ${projects.length} project${projects.length !== 1 ? 's' : ''}`}
      />

      <div className="mb-5 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-800">
        Ds Panel controls site and project access. You can schedule guards only for the locations listed here.
      </div>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : !sites.length ? (
        <EmptyState icon={MapPin} title="No sites assigned" subtitle="A director can assign sites to this account from Ds Panel." />
      ) : (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {sites.map(site => {
            const siteProjects = projectsBySite[site.id] || [];
            return (
              <div key={site.id} className="card flex flex-col gap-4 hover:border-gray-300 transition-colors">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-gray-50 border border-gray-100 flex items-center justify-center flex-shrink-0 text-gray-400">
                    <Building size={20} />
                  </div>
                  <div>
                    <p className="font-semibold text-gray-900 leading-tight">{site.name}</p>
                    {site.client_name && <p className="text-xs text-gray-500 mt-0.5">{site.client_name}</p>}
                  </div>
                </div>

                <div className="text-sm text-gray-600 space-y-1.5">
                  {site.address && (
                    <div className="flex items-start gap-2">
                      <MapPin size={14} className="text-gray-400 mt-0.5 flex-shrink-0" />
                      <p>{site.address}{site.city ? `, ${site.city}` : ''}</p>
                    </div>
                  )}
                  {site.supervisor && <p className="text-xs text-gray-500 pl-6">Supervisor: {site.supervisor}{site.supervisor_phone ? ` · ${site.supervisor_phone}` : ''}</p>}
                </div>

                <div className="border-t border-gray-100 pt-3">
                  <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gray-500">
                    <FolderKanban size={14} /> Projects
                  </div>
                  {siteProjects.length ? (
                    <div className="flex flex-wrap gap-2">
                      {siteProjects.map(project => (
                        <span key={project.id} className="rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs text-gray-700">
                          {project.name}{project.code ? ` · ${project.code}` : ''}
                        </span>
                      ))}
                    </div>
                  ) : <p className="text-xs text-gray-400">No projects assigned at this site.</p>}
                </div>

                {site.instructions && <p className="text-xs text-gray-500 italic line-clamp-2">{site.instructions}</p>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
