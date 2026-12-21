import LoadingState from "../components/ui/loading-state";
import { Search, ShieldCheck } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { api } from '../api/client.js';
import PageHeader from '../components/PageHeader.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import RosterPages from '../components/RosterPages.jsx';
import { useRosterPage } from '../hooks/useRosterPage.js';

const filters = {
  expired: { label: 'Expired', color: 'bg-red-50 text-red-700' },
  expiring_soon: { label: 'Due in 0–30 days', color: 'bg-orange-50 text-orange-800' },
  expiring: { label: 'Due in 31–60 days', color: 'bg-amber-50 text-amber-800' },
  valid: { label: 'Over 60 days', color: 'bg-green-50 text-green-800' },
  unknown: { label: 'Unknown expiry', color: 'bg-gray-100 text-gray-700' },
};

function Expiry({ guard }) {
  const { days_until_expiry: days, licence_expiry: expiry, licence_status: status } = guard;
  const text = days == null ? 'Unknown' : days < 0 ? `${-days}d overdue`
    : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `${days}d left`;
  return (
    <td className="table-cell">
      {days != null && <p className="mb-1 text-sm">{format(parseISO(expiry.slice(0, 10)), 'MMM d, yyyy')}</p>}
      <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-medium ${filters[status].color}`}>{text}</span>
    </td>
  );
}

export default function Compliance() {
  const roster = useRosterPage(api.compliance);
  const { loading, loadError, load, guards, counts, search, setSearch, filter, setFilter } = roster;
  return (
    <div>
      <PageHeader title="Compliance" subtitle="Licence expiry dates on file, by Toronto calendar day" />
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 mb-5" role="group" aria-label="Filter by licence expiry">
        {Object.entries(filters).map(([key, { label, color }]) => (
          <button key={key} type="button" aria-pressed={key === filter} onClick={() => setFilter(key === filter ? 'all' : key)}
            className={`flex flex-col items-start gap-2 rounded-2xl bg-white border p-4 text-left transition-shadow ${key === filter ? 'border-gray-900 ring-1 ring-gray-900' : 'border-gray-200 hover:shadow-sm'}`}>
            <span className={`px-2.5 py-1 rounded-lg font-semibold text-xl tabular-nums ${color}`}>{counts?.[key] ?? '—'}</span>
            <span className="text-sm font-medium text-gray-700">{label}</span>
          </button>
        ))}
      </div>
      <div className="flex items-center flex-wrap gap-3 mb-4">
        <div className="relative w-full max-w-sm">
          <Search size={16} aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input type="search" aria-label="Search compliance records" maxLength={120} value={search}
            onChange={e => setSearch(e.target.value)} className="input pl-9 rounded-full bg-white shadow-sm"
            placeholder="Name, email, employee # or licence #" />
        </div>
        {filter !== 'all' && <button type="button" className="text-sm font-medium underline" onClick={() => setFilter('all')}>Clear expiry filter</button>}
      </div>
      {loading ? <LoadingState title="Loading records" detail="Checking guard compliance records." />
        : loadError ? <LoadFailure message={loadError} onRetry={load} />
        : !guards.length ? <EmptyState icon={ShieldCheck} title="No records found" />
        : <div className="card p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full" aria-label="Guard licence and document expiry">
              <thead className="bg-gray-50 border-b border-gray-100">
                <tr>{['Guard', 'Licence #', 'Licence expiry', 'Wallet documents', 'Certifications'].map(h => <th scope="col" key={h} className="table-head">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {guards.map(g => (
                  <tr key={g.id} className="hover:bg-gray-50/50">
                    <td className="table-cell">
                      <p className="text-gray-900 text-sm font-medium">{g.full_name}</p>
                      <p className="text-gray-500 text-xs">{g.email}</p>
                    </td>
                    <td className="table-cell font-mono text-xs text-gray-600">{g.licence_number || '—'}</td>
                    <Expiry guard={g} />
                    <td className="table-cell text-xs text-gray-600">
                      <span>{g.total_docs} on file</span>
                      {g.expired_docs > 0 && <p className="text-red-700">{g.expired_docs} expired</p>}
                      {g.expiring_soon_docs > 0 && <p className="text-orange-800">{g.expiring_soon_docs} due within 30 days</p>}
                    </td>
                    <td className="table-cell text-sm text-gray-700">
                      {(g.certifications || []).map(c => typeof c === 'string' ? c : c?.name).filter(Boolean).join(', ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <RosterPages {...roster} />
        </div>}
    </div>
  );
}
