import LoadingState from "../components/ui/loading-state";
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import Badge from '../components/Badge.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { AlertTriangle, Check, CheckCheck } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { canResolveSos, isActiveSos, sosCreatedAt, sosMapUrl } from '../domain/sosAlerts.js';

export default function SosAlerts() {
  const [active, setActive] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('active');
  const [acting, setActing] = useState(new Set());
  const [actionError, setActionError] = useState('');
  const [loadError, setLoadError] = useState('');

  const sequence = useRef(0);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const result = await (tab === 'active' ? api.sosActive() : api.sosHistory());
      if (request !== sequence.current) return;
      if (tab === 'active') setActive(result.alerts);
      else setHistory(result.alerts);
      setLoadError('');
    } catch (error) {
      if (request === sequence.current) setLoadError(error.message || 'Unable to load SOS alerts.');
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [tab]);

  useEffect(() => {
    let cancelled = false;
    let timer;
    async function poll() {
      await load();
      if (!cancelled && tab === 'active') timer = setTimeout(poll, 4000);
    }
    setLoading(true);
    poll();
    return () => { cancelled = true; sequence.current++; clearTimeout(timer); };
  }, [load, tab]);

  async function respond(id, action) {
    setActing(ids => new Set(ids).add(id));
    setActionError('');
    try {
      await action(id);
    } catch {
      setActionError('Could not confirm your response. Check the latest alert status before trying again.');
    } finally {
      await load();
      setActing(ids => {
        const next = new Set(ids);
        next.delete(id);
        return next;
      });
    }
  }

  const list = tab === 'active' ? active : history;
  const pending = active.filter(isActiveSos).length;
  const subtitle = loading ? 'Checking alerts…' : loadError ? 'Unable to refresh alerts'
    : tab === 'history' ? 'Latest 100 resolved alerts' : `${pending} awaiting acknowledgement`;

  return (
    <div>
      <PageHeader title="SOS Alerts" subtitle={subtitle} />

      {tab === 'active' && !loading && !loadError && pending > 0 && (
        <div className="mb-6 bg-red-50 border border-red-200 rounded-xl p-4 flex items-center gap-4 shadow-sm">
          <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0 animate-pulse">
            <AlertTriangle size={20} className="text-red-600" />
          </div>
          <div>
            <p className="text-red-900 font-bold text-lg">{pending} SOS alert{pending > 1 ? 's need' : ' needs'} immediate attention</p>
            <p className="text-red-700 text-sm">Please review and acknowledge alerts below immediately.</p>
          </div>
        </div>
      )}

      <div className="flex gap-2 mb-6">
        {['active', 'history'].map(t => (
          <button key={t} disabled={acting.size > 0} onClick={() => { setActionError(''); setTab(t); }}
            className={`px-5 py-2 rounded-full text-sm font-medium transition-colors ${tab === t ? 'bg-gray-900 text-white shadow-sm' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
            {t === 'active' ? `Active Alerts (${active.length})` : 'Resolved History'}
          </button>
        ))}
      </div>

      {actionError && <p role="alert" className="mb-4 text-sm text-red-700">{actionError}</p>}
      {loading ? <LoadingState title="Loading SOS alerts" detail="Checking for emergency updates." /> : (
        loadError ? <LoadFailure message={loadError} onRetry={load} /> : !list.length ? (
          <EmptyState
            icon={AlertTriangle}
            title={tab === 'active' ? 'No active SOS alerts' : 'No alert history'}
            subtitle={tab === 'active' ? 'Checking for new alerts automatically' : 'Resolved alerts will appear here'}
          />
        ) : (
          <div className="space-y-4">
            {list.map(alert => (
              <div key={alert.id} className={`card ${isActiveSos(alert) ? 'border-red-300 bg-red-50/50 shadow-md ring-1 ring-red-500/20' : 'hover:border-gray-300'}`}>
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-4">
                    <div className={`w-12 h-12 rounded-full flex items-center justify-center flex-shrink-0 ${
                      isActiveSos(alert) ? 'bg-red-100 text-red-600' : alert.status === 'acknowledged' ? 'bg-blue-100 text-blue-600' : 'bg-green-100 text-green-600'
                    }`}>
                      <AlertTriangle size={24} />
                    </div>
                    <div>
                      <div className="flex items-center gap-3 mb-1.5">
                        <p className="font-bold text-gray-900 text-lg">{alert.user?.full_name || alert.user_name || 'Unknown Guard'}</p>
                        <Badge status={alert.status} className={isActiveSos(alert) ? 'text-red-600 animate-pulse' : ''} />
                      </div>
                      {isActiveSos(alert) && <p className="mb-2 text-sm text-gray-700">
                        {alert.dispatch === 'queued' ? 'Notifications queued at the time of the alert. Delivery is unconfirmed.'
                          : alert.dispatch === 'portal_only' ? 'Portal only. No email or SMS was queued.'
                          : alert.dispatch === 'unassigned' ? 'No supervisor was assigned when this alert was sent.'
                          : 'External notification status unavailable.'}
                      </p>}
                      {alert.message && <p className="text-gray-700 text-sm mb-3 bg-white/50 inline-block px-3 py-1.5 rounded-lg border border-gray-100 font-medium">"{alert.message}"</p>}
                      <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-gray-500 font-mono">
                        <span>Triggered: <strong className="text-gray-700">{sosCreatedAt(alert) ? format(parseISO(sosCreatedAt(alert)), 'MMM d, HH:mm:ss') : '—'}</strong></span>
                        {alert.acknowledged_at && <span>Ack'd: <strong className="text-gray-700">{format(parseISO(alert.acknowledged_at), 'HH:mm:ss')}</strong></span>}
                        {alert.resolved_at && <span>Resolved: <strong className="text-gray-700">{format(parseISO(alert.resolved_at), 'HH:mm:ss')}</strong></span>}
                        {sosMapUrl(alert) && (
                          <a href={sosMapUrl(alert)} target="_blank" rel="noopener noreferrer"
                            className="text-blue-600 hover:text-blue-800 underline font-sans font-medium flex items-center gap-1 before:content-['•'] before:text-gray-300 before:no-underline">
                            View on map
                          </a>
                        )}
                      </div>
                    </div>
                  </div>

                  {tab === 'active' && (
                    <div className="flex gap-2 flex-shrink-0 w-full sm:w-auto mt-2 sm:mt-0 pt-3 sm:pt-0 border-t border-gray-100 sm:border-0">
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
        )
      )}
    </div>
  );
}
