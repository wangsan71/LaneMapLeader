import { useState, useCallback } from 'react';
import type { OSRMRoute } from '../types/routing';
import { fetchRoute } from '../services/osrm';
import { t } from '../i18n/core';

export function useRouting() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [routes, setRoutes] = useState<OSRMRoute[]>([]);

  // Silent fetch: no loading/error state side effects. Used for auto re-routing
  // during navigation, where the full-screen loading overlay would be wrong.
  const fetchRoutes = useCallback(
    async (
      originLng: number,
      originLat: number,
      destLng: number,
      destLat: number
    ): Promise<OSRMRoute[] | null> => {
      const data = await fetchRoute(originLng, originLat, destLng, destLat);
      if (data.code !== 'Ok' || !data.routes.length) return null;
      return data.routes;
    },
    []
  );

  const calculateRoute = useCallback(
    async (
      originLng: number,
      originLat: number,
      destLng: number,
      destLat: number
    ) => {
      setLoading(true);
      setError(null);
      setRoutes([]);
      try {
        const result = await fetchRoutes(originLng, originLat, destLng, destLat);
        if (!result) {
          setError(t('route.noRoute'));
          setRoutes([]);
          return null;
        }
        setRoutes(result);
        return result;
      } catch (e) {
        const msg = e instanceof Error ? e.message : t('route.planFailed');
        setError(msg);
        setRoutes([]);
        return null;
      } finally {
        setLoading(false);
      }
    },
    [fetchRoutes]
  );

  const clear = useCallback(() => {
    setRoutes([]);
    setError(null);
  }, []);

  return { loading, error, routes, calculateRoute, fetchRoutes, clear };
}
