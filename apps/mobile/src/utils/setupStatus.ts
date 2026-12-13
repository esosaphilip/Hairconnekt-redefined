// apps/mobile/src/utils/setupStatus.ts
// Pure loader for the team setup status. Fail closed when the request fails.
import { ApiError } from '@/services/apiClient';
import { mapHttpError } from '@/utils/error-messages';
import type { Lang } from '@/contexts/LanguageContext';
import type { SetupStatus } from '@/types/team';

/** The fail-closed status: every team feature is off until the backend says otherwise. */
export const DISABLED_SETUP_STATUS: SetupStatus = {
  featureEnabled: false,
  teamMode: false,
  bookable: false,
  missing: [],
};

/** The next state of a setup-status load. */
export interface SetupStatusState {
  status: SetupStatus;
  error: string | null;
}

/**
 * Runs one setup-status load and returns the next state. Never throws: a failed
 * request resolves to the fail-closed status plus a German message from `mapHttpError`.
 */
export async function loadSetupStatus(
  fetchStatus: () => Promise<SetupStatus>,
  lang: Lang = 'de',
): Promise<SetupStatusState> {
  try {
    const data = await fetchStatus();
    return {
      status: {
        featureEnabled: Boolean(data.featureEnabled),
        teamMode: Boolean(data.teamMode),
        bookable: Boolean(data.bookable),
        missing: Array.isArray(data.missing) ? data.missing : [],
      },
      error: null,
    };
  } catch (err) {
    return {
      status: DISABLED_SETUP_STATUS,
      error: mapHttpError(err instanceof ApiError ? err.status : undefined, undefined, lang),
    };
  }
}
