import { useCallback, useEffect, useRef, useState } from 'react';
import { useAutoRefresh } from './useAutoRefresh.js';

const size = 25;

export function useRosterPage(fetchPage) {
  const [params, setParams] = useState({ query: '', status: 'all', page: 1 });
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
  }, [fetchPage, params]);

  useEffect(() => {
    const timer = setTimeout(load, params.query ? 220 : 0);
    return () => { clearTimeout(timer); request.current++; };
  }, [load, params.query]);
  useAutoRefresh(load, 60_000);

  const current = result?.params === params ? result : null;
  return {
    search: params.query,
    setSearch: query => setParams({ ...params, query, page: 1 }),
    filter: params.status,
    setFilter: status => setParams({ ...params, status, page: 1 }),
    page: params.page,
    setPage: page => setParams({ ...params, page }),
    loading: !current, loadError: current?.error, load,
    guards: current?.data?.guards ?? [], counts: current?.data?.counts,
    total: current?.data?.total, size,
  };
}
