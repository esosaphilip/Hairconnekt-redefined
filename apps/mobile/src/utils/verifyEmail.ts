// apps/mobile/src/utils/verifyEmail.ts
// BUG-114 (HAI-60) — pure helpers for the two email-verification screens.
// Keeping the banner/countdown decision here (instead of inline in the screens)
// is what lets us unit-test that the red and yellow banners never show at once.
// Unit tests: test/t30-bug-114-verify-banner.spec.ts.

/** Which single banner a verify screen may show. At most one at a time. */
export type VerifyEmailBanner = 'none' | 'error' | 'delivery';

export const RESEND_COOLDOWN_ERROR_CODE = 'RESEND_COOLDOWN';
export const EMAIL_DELIVERY_FAILED_ERROR_CODE = 'EMAIL_DELIVERY_FAILED';

/** The app-level resend cooldown, in seconds (must match the backend 2 minutes). */
export const RESEND_COOLDOWN_SECONDS = 120;

export interface VerifyResendOutcome {
  /** The one banner to show (or 'none'). */
  banner: VerifyEmailBanner;
  /** Seconds to seed the resend countdown with (0 = resend is allowed now). */
  countdownSeconds: number;
  /** Translation key for the red banner, or null to use the generic mapper. */
  errorMessageKey: string | null;
  /** HTTP status for the red banner (drives the generic mapper / styling). */
  errorStatus?: number;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;

/** Reads the backend `errorCode` discriminator from a response body, if any. */
export const readErrorCode = (body: unknown): string | null => {
  const record = asRecord(body);
  return record && typeof record.errorCode === 'string' ? record.errorCode : null;
};

/** Reads `retryAfterSeconds`, clamped to 1..120; falls back to the full cooldown. */
export const readRetryAfterSeconds = (body: unknown): number => {
  const record = asRecord(body);
  const raw = record?.retryAfterSeconds;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return RESEND_COOLDOWN_SECONDS;
  return Math.min(RESEND_COOLDOWN_SECONDS, Math.max(1, Math.floor(raw)));
};

/**
 * Maps a failed `/auth/resend-verification` call to exactly one banner (or
 * none) plus the resend countdown:
 *  - `RESEND_COOLDOWN` → no banner, start the countdown from `retryAfterSeconds`.
 *  - `EMAIL_DELIVERY_FAILED` (or any 503) → the yellow delivery banner.
 *  - a plain 429 (the abuse throttler, no errorCode) → the red banner.
 *  - anything else → the red banner with the generic mapper.
 */
export const resolveVerifyResendError = (
  status: number | undefined,
  body: unknown,
): VerifyResendOutcome => {
  const errorCode = readErrorCode(body);

  if (errorCode === RESEND_COOLDOWN_ERROR_CODE) {
    return {
      banner: 'none',
      countdownSeconds: readRetryAfterSeconds(body),
      errorMessageKey: null,
    };
  }
  if (errorCode === EMAIL_DELIVERY_FAILED_ERROR_CODE || status === 503) {
    return { banner: 'delivery', countdownSeconds: 0, errorMessageKey: null, errorStatus: status };
  }
  if (status === 410) {
    return {
      banner: 'error',
      countdownSeconds: 0,
      errorMessageKey: 'verifyEmailExpiredCode',
      errorStatus: status,
    };
  }
  if (status === 429) {
    return {
      banner: 'error',
      countdownSeconds: 0,
      errorMessageKey: 'verifyEmailTooManyRequests',
      errorStatus: status,
    };
  }
  return { banner: 'error', countdownSeconds: 0, errorMessageKey: null, errorStatus: status };
};

/** The banner a screen starts with when it arrives carrying `deliveryFailed=1`. */
export const initialVerifyBanner = (deliveryFailed: boolean): VerifyEmailBanner =>
  deliveryFailed ? 'delivery' : 'none';

/** `m:ss` for the "…request a new code in m:ss" copy. */
export const formatCooldownClock = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${rest.toString().padStart(2, '0')}`;
};
