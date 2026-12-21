import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';

// One poll for the navigation, alarm and response page. A refresh after a
// response takes precedence over any read that started before the action.
export function useSosFeed(scope) {
  const [result, setResult] = useState(null);
  const refresh = useRef(null);
  const reload = useCallback(() => refresh.current?.(), []);

  useEffect(() => {
    setResult(null);
    if (!scope) return;
    let version = 0;
    let timer;
    async function poll() {
      clearTimeout(timer);
      const attempt = ++version;
      try {
        const { alerts } = await api.sosActive();
        if (attempt !== version) return;
        if (!Array.isArray(alerts)) throw new Error('Invalid alert response');
        setResult({ scope, alerts });
      } catch {
        if (attempt !== version) return;
        setResult({ scope, error: 'Unable to refresh SOS alerts. Retrying automatically.' });
      }
      timer = setTimeout(poll, 4000);
    }
    refresh.current = poll;
    poll();
    return () => {
      version++;
      clearTimeout(timer);
      refresh.current = null;
    };
  }, [scope]);

  const current = scope && result?.scope === scope ? result : null;
  return { alerts: current?.alerts, error: current?.error, loading: !current, refresh: reload };
}
