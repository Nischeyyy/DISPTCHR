import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { useAutoRefresh } from './useAutoRefresh.js';
import { useDirectoryPage } from './useRosterPage.js';

export function useShiftPage(marketplace = false) {
  const directory = useDirectoryPage(marketplace ? api.openShifts : api.shifts,
    { duration: null, period: marketplace ? 'current' : 'all' }, marketplace ? 12 : 25, 30_000);
  const [options, setOptions] = useState(null);
  const version = useRef(0);
  // Keep the map and shift editor mounted while searching or dragging the slider.
  // A search should never re-download the whole staffing directory.
  const refreshOptions = useCallback(async () => {
    const current = ++version.current;
    try {
      const choices = await api.schedulingOptions();
      if (version.current === current) setOptions(choices);
    } catch (error) {
      if (version.current === current) setOptions({ error: error.message || 'Unable to load shift options.' });
    }
  }, []);
  useEffect(() => {
    refreshOptions();
    return () => { version.current++; };
  }, [refreshOptions]);
  useAutoRefresh(refreshOptions, 60_000);
  const { duration, period } = directory.params;
  return {
    ...directory,
    guards: options?.guards ?? [], sites: options?.sites ?? [], projects: options?.projects ?? [],
    shifts: directory.data?.shifts ?? [],
    loading: !options || directory.loading,
    loadError: options?.error || directory.loadError,
    retry: () => { refreshOptions(); directory.load(); },
    duration, setDuration: value => directory.change({ duration: value }),
    reviewTotal: directory.previous?.review_total,
    period, setPeriod: value => directory.change({ period: value, duration: null, ...(value === 'review' && { query: '' }) }),
    maxHours: Math.max(duration?.[1] || 0, Math.ceil(directory.previous?.max_hours || 0)),
  };
}
