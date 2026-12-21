import { Search } from 'lucide-react';
import { RangeFilter } from '@/components/ui/dual-range-slider';

export default function ShiftFilters({ directory, marketplace = false }) {
  const { search, setSearch, period, setPeriod, duration, setDuration, maxHours } = directory;
  const hint = marketplace ? 'Search sites or projects' : 'Search guards, sites or projects';
  const periods = [['current', 'Current & upcoming'], ['past', 'Past'], ['all', 'All']];
  if (!marketplace && (directory.reviewTotal > 0 || period === 'review')) {
    periods.push(['review', 'Needs review' + (directory.reviewTotal != null ? ' · ' + directory.reviewTotal : '')]);
  }
  return (
    <div className="mb-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input type="search" aria-label={hint} maxLength={120} value={search} onChange={e => setSearch(e.target.value)}
            className="input pl-9 rounded-full bg-white shadow-sm" placeholder={hint + '…'} />
        </div>
        <div className="inline-flex flex-wrap rounded-xl bg-gray-100 p-1" role="group" aria-label="Shift period">
          {periods.map(([key, label]) => (
            <button type="button" key={key} aria-pressed={period === key} onClick={() => setPeriod(key)}
              className={'rounded-lg px-3 py-2 text-sm font-medium ' +
                (period === key ? 'bg-white text-gray-950 shadow-sm' :
                  key === 'review' ? 'text-amber-900 hover:bg-amber-50' : 'text-gray-600 hover:text-gray-900')}>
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
