// apps/mobile/src/hooks/useSetupStatus.ts
// Loads the team setup status for the signed-in provider and fails closed.
import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { ApiError, apiJson } from '@/services/apiClient';
import type { SetupStatus } from '@/types/team';

const DISABLED_STATUS: SetupStatus = {
  featureEnabled: false,
  teamMode: false,
  bookable: false,
  missing: [],
};

export interface UseSetupStatusResult extends SetupStatus {
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

export function useSetupStatus(): UseSetupStatusResult {
  const [status, setStatus] = useState<SetupStatus>(DISABLED_STATUS);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState<number>(0);

  const refresh = useCallback(() => {
    setReloadKey((key) => key + 1);
  }, []);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;

      const run = async () => {
        setLoading(true);
        try {
          const data = await apiJson<SetupStatus>('/providers/me/setup-status', { auth: true });
          if (cancelled) return;
          setStatus({
            featureEnabled: Boolean(data.featureEnabled),
            teamMode: Boolean(data.teamMode),
            bookable: Boolean(data.bookable),
            missing: Array.isArray(data.missing) ? data.missing : [],
          });
          setError(null);
        } catch (err) {
          if (cancelled) return;
          // Signed-out or non-provider callers have no team setup: fail closed.
          setStatus(DISABLED_STATUS);
          setError(err instanceof ApiError ? err.message : 'Setup status unavailable');
        } finally {
          if (!cancelled) setLoading(false);
        }
      };

      void run();

      return () => {
        cancelled = true;
      };
    }, [reloadKey]),
  );

  return { ...status, loading, error, refresh };
}
