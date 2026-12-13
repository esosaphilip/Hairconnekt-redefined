// apps/mobile/src/hooks/useSetupStatus.ts
// Loads the team setup status for the signed-in provider and fails closed.
import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { getSetupStatus } from '@/services/teamService';
import { DISABLED_SETUP_STATUS, loadSetupStatus } from '@/utils/setupStatus';
import type { SetupStatus } from '@/types/team';

export interface UseSetupStatusResult extends SetupStatus {
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

export function useSetupStatus(): UseSetupStatusResult {
  const [status, setStatus] = useState<SetupStatus>(DISABLED_SETUP_STATUS);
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
        // Fail closed on any error; the loader never throws.
        const next = await loadSetupStatus(getSetupStatus);
        if (cancelled) return;
        setStatus(next.status);
        setError(next.error);
        setLoading(false);
      };

      void run();

      return () => {
        cancelled = true;
      };
    }, [reloadKey]),
  );

  return { ...status, loading, error, refresh };
}
