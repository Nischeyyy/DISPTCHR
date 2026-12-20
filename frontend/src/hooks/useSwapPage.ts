import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { readSwaps, type SwapPage } from "@/src/api/swaps";
import { errorMessage } from "@/src/components/LoadError";

export function useSwapPage<T extends Parameters<typeof readSwaps>[0]>(initial: T) {
  const [{ view, page }, setParams] = useState({ view: initial, page: 1 });
  const [result, setResult] = useState<SwapPage>();
  const [loading, setLoading] = useState(true);
  const [loadError, setError] = useState("");
  const version = useRef(0);
  const load = useCallback(async () => {
    const current = ++version.current;
    setLoading(true);
    setError("");
    try {
      const data = await readSwaps(view, page);
      if (current !== version.current) return;
      const last = Math.max(1, Math.ceil(data.total / data.size));
      if (page > last) {
        setParams({ view, page: last });
        return;
      }
      setResult(data);
    } catch (error) {
      if (current === version.current) setError(errorMessage(error, "Unable to load shift swaps."));
    } finally {
      if (current === version.current) setLoading(false);
    }
  }, [view, page]);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { version.current++; };
  }, [load]));

  function select(next: T, number = 1) {
    if (next === view && number === page) return load();
    version.current++;
    setLoading(true);
    setResult(undefined);
    setParams({ view: next, page: number });
  }

  return {
    view, page, select, load, loading, loadError,
    swaps: result?.swaps ?? [], total: result?.total ?? 0,
    pages: result ? Math.ceil(result.total / result.size) : 0,
  };
}
