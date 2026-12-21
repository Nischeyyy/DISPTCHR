import LoadingState from "../components/ui/loading-state";
import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Radio, MapPin, RefreshCw } from 'lucide-react';
import { format } from 'date-fns';
import { liveLocation } from '../domain/liveLocation.js';

export default function LiveLocations() {
  const [locations, setLocations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');

  const latest = useRef(0);
  async function load() {
    const request = ++latest.current;
    setRefreshing(true);
    try {
      const d = await api.liveLocations();
      if (request !== latest.current) return;
      if (!Array.isArray(d.guards)) throw new Error('Invalid live location response.');
      setLocations(d.guards.map(row => ({ ...row, ...liveLocation(row) })));
      setLastRefresh(new Date());
      setLoadError('');
    } catch (err) {
      if (request !== latest.current) return;
      setLocations([]);
      setLastRefresh(null);
      setLoadError(err.message || 'Unable to load live locations.');
    } finally {
      if (request === latest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => { ++latest.current; clearInterval(t); };
  }, []);

  return (
    <div>
      <PageHeader
        title="Live Locations"
        subtitle={lastRefresh ? `${locations.length} sharing · Updated ${format(lastRefresh, 'HH:mm:ss')}` : 'On-duty guards at assigned sites and projects'}
        action={
          <button onClick={load} disabled={refreshing} className="btn-secondary flex items-center gap-2">
            <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />
            Refresh
          </button>
        }
      />

      <p className="text-sm text-gray-500 mb-6">Refreshes every 30 seconds. Readings older than 15 minutes are marked stale.</p>

      {loading ? <LoadingState title="Loading locations" detail="Checking for on-duty guards." /> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        !locations.length ? (
          <EmptyState
            icon={Radio}
            title="No active location data"
            subtitle="Only on-duty guards sharing their location at your assigned sites and projects appear here."
          />
        ) : (
          <div className="space-y-4">


            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
              {locations.map((loc, i) => (
                <div key={loc.user_id || i} className="card space-y-4 hover:border-gray-300 transition-colors">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-green-50 flex items-center justify-center text-green-700 font-semibold text-sm flex-shrink-0 border border-green-200">
                      {(loc.full_name || loc.user?.full_name || '?')[0].toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-gray-900 truncate">{loc.full_name || loc.user?.full_name || 'Unknown'}</p>
                      {loc.name && <p className="text-xs text-gray-500 truncate font-medium">{loc.name}</p>}
                    </div>
                    <span className={`text-xs font-semibold ${loc.label === 'Recent GPS' ? 'text-green-700' : 'text-amber-800'}`}>{loc.label}</span>
                  </div>

                  {loc.mapUrl ? (
                    <a
                      href={loc.mapUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block bg-gray-50 hover:bg-gray-100 border border-gray-100 rounded-lg px-4 py-3 transition-colors group"
                    >
                      <div className="flex items-center gap-2 mb-1">
                        <MapPin size={14} className="text-blue-600" />
                        <span className="text-xs text-blue-600 font-medium group-hover:text-blue-800">Open in Maps →</span>
                      </div>
                      <p className="font-mono text-xs text-gray-600 font-medium mt-1">{loc.coordinates}</p>
                      {Number.isFinite(loc.accuracy_m) && <p className="text-xs text-gray-500">±{Math.round(loc.accuracy_m)} m accuracy</p>}
                    </a>
                  ) : (
                    <div className="bg-gray-50 border border-gray-100 rounded-lg px-4 py-3 text-xs text-gray-500 italic font-medium">
                      No GPS coordinates available
                    </div>
                  )}

                  {loc.observedAt && (
                    <div className="flex items-center gap-2 pt-2 border-t border-gray-100">
                       <Radio size={12} className="text-gray-400" />
                       <p className="text-xs text-gray-500 font-medium">
                         {loc.last_ping_ts ? 'Last GPS update' : 'Clock-in'} · <span className="text-gray-900">{format(loc.observedAt, 'MMM d, HH:mm:ss')}</span>
                       </p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )
      )}
    </div>
  );
}
