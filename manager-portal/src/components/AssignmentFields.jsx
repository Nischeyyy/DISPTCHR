import { selectAssignment } from '../domain/adminForms.js';

export default function AssignmentFields({ form, setForm, sites, projects }) {
  const project = projects.find(item => item.id === form.project_id);
  const selectProject = event => {
    const chosen = selectAssignment(event.target.value, projects, sites);
    setForm(previous => ({ ...previous, ...chosen }));
  };
  return <>
    <label className="col-span-2">
      <span className="label">Permanent site</span>
      <select className="input" value={form.site_id} disabled={Boolean(project)}
        onChange={event => {
          const site_id = event.target.value;
          setForm(previous => ({ ...previous, site_id }));
        }}>
        <option value="">— No permanent site —</option>
        {sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
      </select>
    </label>
    <label className="col-span-2">
      <span className="label">Temporary assignment</span>
      <select className="input" value={form.project_id} onChange={selectProject}>
        <option value="">— No temporary assignment —</option>
        {projects.map(item => <option key={item.id} value={item.id}>
          {item.name}{item.code ? ' · ' + item.code : ''} · {item.start_date} – {item.end_date}
        </option>)}
      </select>
      <span className="block mt-1 text-xs text-gray-600">
        {project ? 'Project clock-in location · ' + project.address : 'Choose a permanent site or a temporary assignment.'}
      </span>
    </label>
  </>;
}
