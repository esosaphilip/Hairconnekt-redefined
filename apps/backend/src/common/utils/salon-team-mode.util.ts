/**
 * Feature switch for the Salon & Barbershop team feature (spec 1.0.7 §0.1).
 *
 * `SALON_TEAM_MODE` = `off` | `allowlist` | `on`. Missing or unknown = `off`.
 * `SALON_TEAM_MODE_PROVIDER_IDS` = comma-separated provider ids (used when `allowlist`).
 *
 * Read `process.env` directly — same style as `OTP_DEV_MODE` (no ConfigService / flag pattern exists).
 * Eseosa sets these env vars in Render; agents never touch Render.
 */

export type SalonTeamMode = 'off' | 'allowlist' | 'on';

const VALID_MODES: SalonTeamMode[] = ['off', 'allowlist', 'on'];

/**
 * Resolves the configured mode. `unknown` is true when a non-empty value was set
 * that is not one of the three valid modes (callers can log a warning at startup).
 */
export function getSalonTeamMode(): { mode: SalonTeamMode; unknown: boolean } {
  const raw = (process.env.SALON_TEAM_MODE ?? '').trim().toLowerCase();
  if ((VALID_MODES as string[]).includes(raw)) {
    return { mode: raw as SalonTeamMode, unknown: false };
  }
  // Missing (empty) or unknown value → off.
  return { mode: 'off', unknown: raw !== '' };
}

/**
 * Parses `SALON_TEAM_MODE_PROVIDER_IDS` into a trimmed list (empty entries dropped).
 */
export function getSalonTeamModeProviderIds(): string[] {
  return (process.env.SALON_TEAM_MODE_PROVIDER_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
}

/**
 * True when the team feature is enabled for this provider.
 * `on` → all providers; `allowlist` → only listed ids; `off`/unknown/missing → none.
 */
export function isTeamFeatureEnabled(providerId: string): boolean {
  const { mode } = getSalonTeamMode();
  if (mode === 'on') return true;
  if (mode === 'allowlist') return getSalonTeamModeProviderIds().includes(providerId);
  return false;
}

/**
 * Human-readable label for the startup log (never includes the ids themselves).
 */
export function describeSalonTeamMode(): string {
  const { mode } = getSalonTeamMode();
  if (mode === 'allowlist') {
    return `allowlist (${getSalonTeamModeProviderIds().length} ids)`;
  }
  return mode;
}
