/**
 * useTracker — loads the paper-trade tracker (one row per tracked breakout).
 * The dataset is small (~120 positions), so filtering and sorting happen in
 * the page; the hook only owns fetching and refresh state.
 */

import { useState, useEffect, useCallback } from 'react';
import { fetchTrackerPositions } from '../api/screenerApi.ts';
import type { TrackerData } from '../types/index.ts';

interface UseTrackerResult {
  data: TrackerData | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

export function useTracker(): UseTrackerResult {
  const [data, setData] = useState<TrackerData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);

  const refetch = useCallback(() => setFetchCount((c) => c + 1), []);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const result = await fetchTrackerPositions();
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load tracker data');
          setData(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();

    return () => {
      cancelled = true;
    };
  }, [fetchCount]);

  return { data, loading, error, refetch };
}
