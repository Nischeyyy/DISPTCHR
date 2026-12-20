import { AlertTriangle, ClipboardCheck } from 'lucide-react';
import { format, parseISO } from 'date-fns';

const day = value => format(parseISO(value), 'MMM d, yyyy');
const range = (start, end) => start === end ? day(start) : day(start) + ' – ' + day(end);

function Period({ row }) {
  return (
    <li className="space-y-1 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <strong>{range(row.period_start, row.period_end)}</strong>
        <span className="text-xs font-medium">{row.source} · <span className="capitalize">{row.status}</span></span>
      </div>
      <p className="tabular-nums text-gray-700">
        {row.hours.toFixed(2)} hours {row.gross != null && <>· ${row.gross.toFixed(2)} gross</>}
      </p>
      {row.days && <p className="text-xs leading-5 text-amber-950">
        {row.days.length ? 'Shared work dates · ' + row.days.map(day).join(', ') :
          'Shared period · ' + range(row.first, row.last)}
      </p>}
    </li>
  );
}

export function PayrollOverlap({ matches }) {
  if (!matches.length) return null;
  return (
    <section aria-label="Review overlapping work" className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-gray-900">
      <h3 className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="shrink-0 text-amber-800" size={17} aria-hidden />
        Check for duplicate pay
      </h3>
      <p>This guard has other pay on file for these dates. Compare the work before continuing.</p>
      <ul className="max-h-48 overflow-y-auto divide-y divide-amber-200 rounded-lg bg-white p-3">
        {matches.map(row => <Period key={row.id} row={row} />)}
      </ul>
      <label className="block font-medium">
        Why are these separate payments?
        <textarea className="input mt-1 resize-y bg-white" name="overlap_reason" required rows={2}
          maxLength={1000} aria-describedby="overlap-tip" />
      </label>
      <p id="overlap-tip" className="text-xs leading-5 text-amber-950">
        Only payroll managers can see this note. If the work is the same, cancel this edit and correct the duplicate.
      </p>
    </section>
  );
}

export function PayrollReviews({ history }) {
  const reviews = history?.filter(event => event.overlap_review) ?? [];
  if (!reviews.length) return null;
  return (
    <section aria-label="Overlap reviews" className="space-y-3 text-sm text-gray-900">
      <h3 className="flex items-center gap-2 font-semibold"><ClipboardCheck size={16} aria-hidden /> Overlap reviews</h3>
      {reviews.map(({ at, overlap_review: review }, index) => (
        <div key={index} className="space-y-2 rounded-xl border border-gray-200 p-4">
          <p className="text-xs text-gray-600">{format(parseISO(at), 'MMM d, yyyy · h:mm a')}</p>
          <p className="whitespace-pre-wrap break-words">{review.reason}</p>
          <details>
            <summary className="cursor-pointer font-medium">Compared periods ({review.periods.length})</summary>
            <ul className="divide-y divide-gray-200 pt-3">
              {review.periods.map(row => <Period key={row.id} row={row} />)}
            </ul>
          </details>
        </div>
      ))}
    </section>
  );
}
