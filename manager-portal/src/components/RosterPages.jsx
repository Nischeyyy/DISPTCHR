import { ChevronLeft, ChevronRight } from 'lucide-react';

export default function RosterPages({ page, setPage, size, total, label = "Roster pages" }) {
  if (!total) return null;
  const last = Math.ceil(total / size);
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 px-4 py-3 text-sm text-gray-600">
      <span aria-live="polite" className="tabular-nums">
        {(page - 1) * size + 1}–{Math.min(page * size, total)} of {total}
      </span>
      {last > 1 && <div className="flex gap-2 items-center">
        <button type="button" aria-label="Previous page" className="p-3 rounded-lg hover:bg-gray-100 disabled:opacity-30"
          onClick={() => setPage(page - 1)} disabled={page <= 1}><ChevronLeft size={17} /></button>
        <span>Page {page} of {last}</span>
        <button type="button" aria-label="Next page" className="p-3 rounded-lg hover:bg-gray-100 disabled:opacity-30"
          onClick={() => setPage(page + 1)} disabled={page >= last}><ChevronRight size={17} /></button>
      </div>}
    </nav>
  );
}
