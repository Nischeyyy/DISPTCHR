import SoftFocusSwap from "@/components/ui/soft-focus-swap";
import { WorkspaceNames } from "@/components/ui/rotating-words";
import { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAutoRefresh } from '../hooks/useAutoRefresh.js';
import { AgencyDashboard, RecentRecords } from "@/components/ui/agency-dashboard";
import { hasManagerPermission, MANAGER_PERMISSIONS } from '../auth/permissions.js';
import PageHeader from '../components/PageHeader.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Users, Calendar, Clock } from 'lucide-react';
import { format } from 'date-fns';

export default function Dashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const { workspaces, user } = useOutletContext();

  const load = useCallback(async () => {
    try {
      const d = await api.dashboard();
      setData(d);
      setLoadError('');
    } catch (reason) {
      setLoadError(reason?.message || 'Dashboard information could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useAutoRefresh(load, 30_000);

  return <>
    <div className="portal-dashboard-title">
      <PageHeader title="Dashboard" subtitle={format(new Date(), 'EEEE, d MMMM yyyy')} />
      <WorkspaceNames names={workspaces} />
    </div>
    <SoftFocusSwap loading={loading} inView={false} loadingLabel="Loading dashboard"
      blur={4} duration={0.3} offset={6}
      fallback={<div aria-hidden="true" className="grid gap-5 motion-safe:animate-pulse lg:grid-cols-3">
        {[0, 1, 2].map(i => <div key={i} className="h-40 rounded-2xl border border-gray-200 bg-white p-6">
          <div className="mb-6 h-4 w-1/2 rounded-full bg-gray-100" />
          <div className="mb-4 h-7 w-1/4 rounded-lg bg-gray-100" />
          <div className="h-3 w-2/3 rounded-full bg-gray-100" />
        </div>)}
      </div>}>
      {loadError || !data
        ? <LoadFailure message={loadError || 'Dashboard information could not be loaded.'} onRetry={() => { setLoading(true); load(); }} />
        : <DashboardContent data={data} user={user} />}
    </SoftFocusSwap>
  </>;
}

function DashboardContent({ data, user }) {
  const navigate = useNavigate();
  const can = key => hasManagerPermission(user, MANAGER_PERMISSIONS[key]);
  const action = (key, label, path = '/' + key) => can(key) ? { label, run: () => navigate(path) } : undefined;
  const series = (data.shift_activity ?? []).map(day => ({
    date: day.date, first: day.sites, second: day.projects,
  }));
  const today = series.at(-1);
  const incidents = can('incidents') && data.recent_incidents;
  const entries = can('timeclock') && data.active_entries;
  const metrics = [
    {
      title: 'Shifts today', icon: Calendar, value: data.shifts_today, caption: 'Scheduled starts today',
      action: action('shifts', 'Open shifts'),
      chips: today ? [{ label: 'Sites', value: today.first }, { label: 'Projects', value: today.second }] : [],
    },
    {
      title: 'Clocked in', icon: Clock, value: data.active_clocked, caption: 'Active timeclock entries',
      action: action('timeclock', 'Open timeclock'),
      chips: incidents ? [{ label: 'Open incidents', value: data.open_incidents, action: action('incidents', 'Open incidents', '/incidents?status=unresolved') }] : [],
    },
    {
      title: 'Guards', icon: Users, value: data.total_guards, caption: 'Guards on assigned shifts',
      action: action('guards', 'Open guards'),
      chips: can('payroll') && data.pending_payroll != null ?
        [{ label: 'Pending payroll', value: data.pending_payroll, action: action('payroll', 'Review payroll') }] : [],
    },
  ];
  return (
    <AgencyDashboard metrics={metrics}
      activity={series.length ? { title: 'Shift activity', series, labels: ['Sites', 'Projects'], unit: 'days' } : undefined}
      mix={days => ({
        title: 'Assignment mix', caption: 'shifts in the last ' + days.length + ' days',
        parts: [
          { label: 'Sites', count: days.reduce((sum, day) => sum + day.first, 0) },
          { label: 'Projects', count: days.reduce((sum, day) => sum + day.second, 0) },
        ].sort((a, b) => b.count - a.count),
      })}>
      {entries && <RecentRecords title="Currently clocked in" headings={['Guard', 'Assignment', 'Status', 'Clocked in']}
        action={action('timeclock', 'Timeclock')} empty="No guards currently on duty."
        rows={entries.map(entry => ({
          id: entry.id, status: 'On duty', order: Date.parse(entry.clock_in) || 0,
          cells: [<Link key={entry.id} to="/timeclock">{entry.user?.full_name || entry.user_id}</Link>,
            entry.project?.name || entry.site?.name || 'Unknown assignment',
            <span key="status" className="forest-status">On duty</span>,
            entry.clock_in ? format(new Date(entry.clock_in), 'MMM d, HH:mm') : '—'],
        }))} />}
      {incidents && <RecentRecords title="Recent incidents" headings={['Incident', 'Status', 'Reported']}
        action={action('incidents', 'All incidents')} empty="No recent incidents."
        rows={incidents.map(incident => {
          const status = (incident.status || 'Unknown').replaceAll('_', ' ').replace(/^./, s => s.toUpperCase());
          return {
            id: incident.id, status, order: Date.parse(incident.created_at) || 0,
            cells: [<Link key={incident.id} to={'/incidents?report=' + encodeURIComponent(incident.id)}>{incident.title || incident.type}</Link>,
              <span key="status" className="forest-status">{status}</span>,
              incident.created_at ? format(new Date(incident.created_at), 'MMM d, HH:mm') : '—'],
          };
        })} />}
    </AgencyDashboard>
  );
}
