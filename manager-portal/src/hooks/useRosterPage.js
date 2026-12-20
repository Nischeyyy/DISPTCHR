import { useCallback, useEffect, useRef, useState } from 'react';
import { useAutoRefresh } from './useAutoRefresh.js';

export function useDirectoryPage(fetchPage, initial, size, refreshMs) {
  const [params, setParams] = useState({ query: '', page: 1, ...initial });
  const [result, setResult] = useState(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const current = ++request.current;
    try {
      const data = await fetchPage({ ...params, size });
      if (current !== request.current) return;
      const last = Math.max(1, Math.ceil(data.total / size));
      if (params.page > last) {
        setParams({ ...params, page: last });
        return;
      }
      setResult({ params, data });
    } catch (error) {
      if (current === request.current) setResult({ params, error: error.message || 'Unable to load records.' });
    }
  }, [fetchPage, params, size]);

  useEffect(() => {
    const timer = setTimeout(load, params.query || params.duration ? 220 : 0);
    return () => { clearTimeout(timer); request.current++; };
  }, [load, params.query, params.duration]);
  useAutoRefresh(load, refreshMs);

  const current = result?.params === params ? result : null;
  return {
    search: params.query,
    setSearch: query => setParams({ ...params, query, page: 1 }),
    params, change: fields => setParams(current => ({ ...current, ...fields, page: 1 })),
    data: current?.data, previous: result?.data,
    page: params.page,
    setPage: page => setParams({ ...params, page }),
    loading: !current, loadError: current?.error, load,
    total: current?.data?.total, size,
  };
}

export function useRosterPage(fetchPage) {
  const directory = useDirectoryPage(fetchPage, { status: 'all' }, 25, 60_000);
  return {
    ...directory,
    filter: directory.params.status,
    setFilter: status => directory.change({ status }),
    guards: directory.data?.guards ?? [], counts: directory.data?.counts,
  };
}
