import { Search } from 'lucide-react';
import { RangeFilter } from '@/components/ui/dual-range-slider';

export default function ShiftFilters({ directory, marketplace = false }) {
  const { search, setSearch, period, setPeriod, duration, setDuration, maxHours } = directory;
  const hint = marketplace ? 'Search sites or projects' : 'Search guards, sites or projects';
  return (
    <div className="mb-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input type="search" aria-label={hint} maxLength={120} value={search} onChange={e => setSearch(e.target.value)}
            className="input pl-9 rounded-full bg-white shadow-sm" placeholder={hint + '…'} />
        </div>
        <div className="inline-flex rounded-xl bg-gray-100 p-1" role="group" aria-label="Shift period">
          {[['current', 'Current & upcoming'], ['past', 'Past'], ['all', 'All']].map(([key, label]) => (
            <button type="button" key={key} aria-pressed={period === key} onClick={() => setPeriod(key)}
              className={'rounded-lg px-3 py-2 text-sm font-medium ' +
                (period === key ? 'bg-white text-gray-950 shadow-sm' : 'text-gray-600 hover:text-gray-900')}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <RangeFilter label="Shift length" max={maxHours} step={0.25} format={v => v + ' h'}
        value={duration} onChange={setDuration} />
    </div>
  );
}
