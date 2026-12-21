import LoadingState from "../components/ui/loading-state";
import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import Badge from '../components/Badge.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { AlertTriangle, Check, CheckCheck } from 'lucide-react';

import { canResolveSos, isActiveSos, sosCreatedAt, sosMapUrl } from '../domain/sosAlerts.js';

const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
});

function stamp(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? dateFormat.format(time) : '—';
}

function AlertList({ alerts, respond, acting }) {
  return (
    <div className="space-y-4">
      {alerts.map(alert => (
        <div key={alert.id} className={`card ${isActiveSos(alert) ? 'border-red-300 bg-red-50/50 shadow-md ring-1 ring-red-500/20' : 'hover:border-gray-300'}`}>
          <div className="flex flex-col xl:flex-row items-start xl:items-center justify-between gap-4">
            <div className="flex min-w-0 items-start gap-4 [overflow-wrap:anywhere]">
              <div className={`w-12 h-12 rounded-full flex items-center justify-center flex-shrink-0 ${
                isActiveSos(alert) ? 'bg-red-100 text-red-600' : alert.status === 'acknowledged' ? 'bg-blue-100 text-blue-600' : 'bg-green-100 text-green-600'
              }`}>
                <AlertTriangle size={24} />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-3 mb-1.5">
                  <p className="font-bold text-gray-900 text-lg">{alert.user?.full_name || alert.user_name || 'Unknown Guard'}</p>
                  <Badge status={alert.status} className={isActiveSos(alert) ? 'text-red-600 animate-pulse' : ''} />
                </div>
                {alert.employee_number && <p className="mb-2 text-xs text-gray-600">Employee {alert.employee_number}</p>}
                {isActiveSos(alert) && <p className="mb-2 text-sm text-gray-700">
                  {alert.dispatch === 'queued' ? 'Notifications queued at the time of the alert. Delivery is unconfirmed.'
                    : alert.dispatch === 'portal_only' ? 'Portal only. No email or SMS was queued.'
                    : alert.dispatch === 'unassigned' ? 'No supervisor was assigned when this alert was sent.'
                    : 'External notification status unavailable.'}
                </p>}
                {alert.message && <p className="text-gray-700 text-sm mb-3 bg-white/50 inline-block px-3 py-1.5 rounded-lg border border-gray-100 font-medium">"{alert.message}"</p>}
                <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-gray-500 font-mono">
                  <span>Triggered: <strong className="text-gray-700">{sosCreatedAt(alert) ? stamp(sosCreatedAt(alert)) : '—'}</strong></span>
                  {alert.acknowledged_at && <span>Acknowledged: <strong className="text-gray-700">{stamp(alert.acknowledged_at)}</strong></span>}
                  {alert.resolved_at && <span>Resolved: <strong className="text-gray-700">{stamp(alert.resolved_at)}</strong></span>}
                  {sosMapUrl(alert) && (
                    <a href={sosMapUrl(alert)} target="_blank" rel="noopener noreferrer"
                      className="text-blue-600 hover:text-blue-800 underline font-sans font-medium flex items-center gap-1 before:content-['•'] before:text-gray-300 before:no-underline">
                      View on map
                    </a>
                  )}
                </div>
              </div>
            </div>

            {respond && (
              <div className="flex flex-wrap gap-2 flex-shrink-0 w-full xl:w-auto mt-2 xl:mt-0 pt-3 xl:pt-0 border-t border-gray-100 xl:border-0">
                {isActiveSos(alert) && (
                  <button onClick={() => respond(alert.id, api.sosAck)} disabled={acting.has(alert.id)}
                    className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors font-medium border border-blue-200">
                    <Check size={16} /> Acknowledge
                  </button>
                )}
                {canResolveSos(alert) && (
                  <button onClick={() => respond(alert.id, api.sosResolve)} disabled={acting.has(alert.id)}
                    className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm bg-green-50 text-green-700 hover:bg-green-100 transition-colors font-medium border border-green-200">
                    <CheckCheck size={16} /> Mark Resolved
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

const defaults = { query: '', day: '', response: 'all' };

function ResolvedHistory({ filters, setFilters }) {
  const [cursors, setCursors] = useState([null]);
  const [result, setResult] = useState(null);
  const before = cursors.at(-1);
  const filtered = filters.day || filters.query.trim() || filters.response !== 'all';

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const page = await api.sosHistory({ ...filters, day: filters.day || null, before });
        if (!Array.isArray(page.alerts)) throw new Error();
        if (!stale) setResult({ cursors, ...page });
      } catch {
        if (!stale) setResult({ cursors, error: 'Could not load resolved alerts. Try again from the newest matches.' });
      }
    }, filters.query && !before ? 250 : 0);
    return () => { stale = true; clearTimeout(timer); };
  }, [filters, before, cursors]);

  function change(update) {
    setCursors([null]);
    setFilters({ ...filters, ...update });
  }

  const page = result?.cursors === cursors ? result : null;
  return (
    <section aria-label="Resolved SOS alerts">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex-1 min-w-[min(100%,15rem)] text-sm font-medium">
          Search history
          <input className="input mt-1" type="search" maxLength={120} value={filters.query}
            placeholder="Guard, employee number or message"
            onChange={event => change({ query: event.target.value })} />
        </label>
        <label className="text-sm font-medium">
          Alert date (Toronto)
          <input className="input mt-1" type="date" min="1901-01-01" max="9998-12-31"
            value={filters.day} onChange={event => change({ day: event.target.value })} />
        </label>
        <label className="text-sm font-medium">
          Response
          <select className="input mt-1" value={filters.response} onChange={event => change({ response: event.target.value })}>
            <option value="all">All responses</option>
            <option value="acknowledged">Acknowledged first</option>
            <option value="direct">Resolved directly</option>
          </select>
        </label>
        {filtered && <button className="btn-secondary" onClick={() => change(defaults)}>Clear filters</button>}
      </div>
      {!page ? <LoadingState title="Loading history" detail="Finding resolved SOS alerts." /> :
        page.error ? <LoadFailure message={page.error} onRetry={() => change({})} /> :
        page.alerts.length ? <AlertList alerts={page.alerts} /> :
        <EmptyState icon={AlertTriangle} title={filtered ? 'No matching alerts' : 'No alert history'}
          subtitle={filtered ? 'Try a different search or clear the filters.' : 'Resolved alerts will appear here.'} />}
      {(before || page?.next_cursor) && !page?.error && (
        <nav aria-label="History pages" className="flex items-center justify-between mt-5 gap-2">
          <button className="btn-secondary" disabled={!before || !page}
            onClick={() => setCursors(cursors.slice(0, -1))}>Newer</button>
          <span className="text-sm" aria-live="polite">Page {cursors.length}</span>
          <button className="btn-secondary" disabled={!page?.next_cursor}
            onClick={() => setCursors([...cursors, page.next_cursor])}>Older</button>
        </nav>
      )}
    </section>
  );
}

export default function SosAlerts() {
  const { sosFeed: feed } = useOutletContext();
  const [history, setHistory] = useState(false);
  const [filters, setFilters] = useState(defaults);
  const [acting, setActing] = useState(new Set());
  const [actionError, setActionError] = useState('');
  const active = feed.alerts;
  const pending = active?.filter(isActiveSos).length;
  const subtitle = feed.loading ? 'Checking alerts…' : feed.error ? 'Unable to refresh alerts'
    : pending + ' awaiting acknowledgement';

  async function respond(id, action) {
    setActing(ids => new Set(ids).add(id));
    setActionError('');
    try {
      await action(id);
    } catch {
      setActionError('Could not confirm your response. Check the latest alert status before trying again.');
    } finally {
      await feed.refresh();
      setActing(ids => {
        const next = new Set(ids);
        next.delete(id);
        return next;
      });
    }
  }

  return (
    <div>
      <PageHeader title="SOS Alerts" subtitle={subtitle} />
      {pending > 0 && (
        <div role="alert" className="sticky top-0 z-10 mb-5 bg-red-50 border border-red-200 rounded-xl p-4 flex flex-wrap items-center gap-3 shadow-sm">
          <AlertTriangle size={20} className="text-red-600" />
          <p className="flex-1 text-red-900 font-bold">{pending} SOS alert{pending > 1 ? 's need' : ' needs'} immediate attention</p>
          {history && <button className="btn-primary" onClick={() => setHistory(false)}>View active alerts</button>}
        </div>
      )}
      {feed.error && history && <p role="alert" className="mb-4 text-red-700">{feed.error}</p>}
      <div className="flex flex-wrap gap-2 mb-6">
        {[false, true].map(value => (
          <button key={String(value)} disabled={acting.size > 0} aria-pressed={history === value}
            onClick={() => { setActionError(''); setHistory(value); }}
            className={'px-5 py-2 rounded-full text-sm font-medium transition-colors ' +
              (history === value ? 'bg-gray-900 text-white shadow-sm' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50')}>
            {value ? 'Resolved History' : active ? 'Active Alerts (' + active.length + ')' : 'Active Alerts'}
          </button>
        ))}
      </div>
      {actionError && <p role="alert" className="mb-4 text-sm text-red-700">{actionError}</p>}
      {history ? <ResolvedHistory filters={filters} setFilters={setFilters} /> :
        feed.loading ? <LoadingState title="Loading SOS alerts" detail="Checking for emergency updates." /> :
        feed.error ? <LoadFailure message={feed.error} onRetry={feed.refresh} /> :
        active.length ? <AlertList alerts={active} respond={respond} acting={acting} /> :
        <EmptyState icon={AlertTriangle} title="No active SOS alerts" subtitle="Checking for new alerts automatically" />}
    </div>
  );
}
