import LoadingState from "../components/ui/loading-state";
import { useEffect, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { api } from '../api/client.js';
import LoadFailure from './LoadFailure.jsx';
import Modal from './Modal.jsx';

function times(record) {
  const label = iso => iso ? format(parseISO(iso), 'MMM d, yyyy HH:mm:ss') : 'Active';
  return [label(record.clock_in), label(record.clock_out)].join(' – ') +
    (record.hours_worked == null ? '' : ' · ' + record.hours_worked + ' h');
}

export default function TimeAdjustments({ entry, close }) {
  const [changes, setChanges] = useState([]);
  const [next, setNext] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  async function load(before) {
    setLoading(true);
    setError('');
    try {
      const page = await api.timeAdjustments(entry.id, before);
      setChanges(prev => before ? [...prev, ...page.changes] : page.changes);
      setNext(page.next_cursor);
    } catch (err) {
      setError(err.message || 'Could not load adjustments.');
    } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, [entry.id]);

  return (
    <Modal title="Adjustment history" onClose={close} size="lg">
      <p className="text-sm font-semibold">{entry.user?.full_name} · {entry.project?.name || entry.site?.name}</p>
      {changes.map(change => (
        <article key={change.id} className="border-t border-gray-200 mt-4 pt-4 space-y-2 text-sm">
          <h3 className="font-semibold">{change.changed_by_name} · {format(parseISO(change.changed_at), 'MMM d, yyyy HH:mm')}</h3>
          <p className="whitespace-pre-wrap break-words">{change.reason}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs tabular-nums text-gray-700">
            <dt>Before</dt><dd>{times(change.before)}</dd>
            <dt>After</dt><dd>{times(change.after)}</dd>
          </dl>
        </article>
      ))}
      {loading ? <LoadingState title="Loading adjustments" detail="Fetching time adjustment requests." compact /> : error ?
        <LoadFailure message={error} onRetry={() => load(next)} /> :
        next ? <button className="btn-secondary mt-4" onClick={() => load(next)}>Older adjustments</button> :
        !changes.length && <p className="mt-4 text-sm">No detailed history is available for this earlier adjustment.</p>}
    </Modal>
  );
}
