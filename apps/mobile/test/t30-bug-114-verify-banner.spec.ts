import {
  formatCooldownClock,
  initialVerifyBanner,
  readErrorCode,
  readRetryAfterSeconds,
  resolveVerifyResendError,
  RESEND_COOLDOWN_SECONDS,
  type VerifyResendOutcome,
} from '../src/utils/verifyEmail';
import { BASE_TRANSLATIONS, TRANSLATIONS } from '../src/contexts/LanguageContext';

/**
 * BUG-114 / HAI-60 — the verify screens must show exactly ONE banner and map
 * the backend's `errorCode` discriminator to the right behaviour:
 *  - RESEND_COOLDOWN       → start the countdown, no banner
 *  - EMAIL_DELIVERY_FAILED → the yellow delivery banner, resend stays tappable
 *  - a plain 429           → the red "too many times" banner
 */

const BANNERS = ['none', 'error', 'delivery'];

describe('T30 resolveVerifyResendError — RESEND_COOLDOWN (A2)', () => {
  it('starts the countdown and shows no banner', () => {
    const outcome = resolveVerifyResendError(429, {
      errorCode: 'RESEND_COOLDOWN',
      retryAfterSeconds: 97,
      message: 'Bitte warte 97 Sekunden vor dem erneuten Senden.',
    });

    expect(outcome.banner).toBe('none');
    expect(outcome.countdownSeconds).toBe(97);
    expect(outcome.errorMessageKey).toBeNull();
  });

  it('clamps retryAfterSeconds into 1..120', () => {
    expect(readRetryAfterSeconds({ retryAfterSeconds: 0 })).toBe(1);
    expect(readRetryAfterSeconds({ retryAfterSeconds: -5 })).toBe(1);
    expect(readRetryAfterSeconds({ retryAfterSeconds: 9999 })).toBe(RESEND_COOLDOWN_SECONDS);
    expect(readRetryAfterSeconds({ retryAfterSeconds: 37.9 })).toBe(37);
  });

  it('falls back to the full cooldown when retryAfterSeconds is missing or garbage', () => {
    expect(readRetryAfterSeconds({ errorCode: 'RESEND_COOLDOWN' })).toBe(RESEND_COOLDOWN_SECONDS);
    expect(readRetryAfterSeconds({ retryAfterSeconds: 'soon' })).toBe(RESEND_COOLDOWN_SECONDS);
    expect(readRetryAfterSeconds(null)).toBe(RESEND_COOLDOWN_SECONDS);
  });
});

describe('T30 resolveVerifyResendError — EMAIL_DELIVERY_FAILED (A3)', () => {
  it('shows the yellow delivery banner and no red message for the errorCode', () => {
    const outcome = resolveVerifyResendError(503, {
      errorCode: 'EMAIL_DELIVERY_FAILED',
      message: 'Die Bestätigungs-E-Mail konnte nicht gesendet werden.',
    });

    expect(outcome.banner).toBe('delivery');
    expect(outcome.countdownSeconds).toBe(0);
    expect(outcome.errorMessageKey).toBeNull();
  });

  it('treats a bare 503 (no errorCode) as delivery failed too', () => {
    const outcome = resolveVerifyResendError(503, { message: 'Service Unavailable' });
    expect(outcome.banner).toBe('delivery');
    expect(outcome.countdownSeconds).toBe(0);
  });

  it('keeps resend tappable: the delivery outcome carries no countdown', () => {
    const outcome = resolveVerifyResendError(503, { errorCode: 'EMAIL_DELIVERY_FAILED' });
    expect(outcome.countdownSeconds).toBe(0);
  });
});

describe('T30 resolveVerifyResendError — plain 429 (A4)', () => {
  it('shows the red too-many-times banner when there is no errorCode', () => {
    const outcome = resolveVerifyResendError(429, {
      message: 'Zu viele Anfragen. Bitte versuche es später erneut.',
    });

    expect(outcome.banner).toBe('error');
    expect(outcome.errorMessageKey).toBe('verifyEmailTooManyRequests');
    expect(outcome.countdownSeconds).toBe(0);
    expect(outcome.errorStatus).toBe(429);
  });

  it('never mistakes the throttler 429 for the cooldown', () => {
    // Same status as the cooldown, but no errorCode → must be the red banner.
    const outcome = resolveVerifyResendError(429, { message: 'Zu viele Anfragen.' });
    expect(outcome.banner).toBe('error');
    expect(outcome.errorMessageKey).not.toBeNull();
  });
});

describe('T30 one banner at a time (A1)', () => {
  const cases: Array<[string, number | undefined, unknown]> = [
    ['cooldown', 429, { errorCode: 'RESEND_COOLDOWN', retryAfterSeconds: 30 }],
    ['delivery failed', 503, { errorCode: 'EMAIL_DELIVERY_FAILED' }],
    ['plain 429', 429, { message: 'Zu viele Anfragen.' }],
    ['expired', 410, { message: 'expired' }],
    ['generic 500', 500, { message: 'boom' }],
    ['no status', undefined, null],
  ];

  it.each(cases)('%s resolves to exactly one known banner', (_label, status, body) => {
    const outcome = resolveVerifyResendError(status, body);
    expect(BANNERS).toContain(outcome.banner);
  });

  it('never carries a red message key together with the yellow banner', () => {
    for (const [, status, body] of cases) {
      const outcome: VerifyResendOutcome = resolveVerifyResendError(status, body);
      if (outcome.banner === 'delivery') {
        expect(outcome.errorMessageKey).toBeNull();
      }
    }
  });
});

describe('T30 formatCooldownClock', () => {
  it('renders m:ss', () => {
    expect(formatCooldownClock(0)).toBe('0:00');
    expect(formatCooldownClock(9)).toBe('0:09');
    expect(formatCooldownClock(59)).toBe('0:59');
    expect(formatCooldownClock(60)).toBe('1:00');
    expect(formatCooldownClock(97)).toBe('1:37');
    expect(formatCooldownClock(120)).toBe('2:00');
  });

  it('never goes negative', () => {
    expect(formatCooldownClock(-10)).toBe('0:00');
  });
});

describe('T30 initialVerifyBanner (A5)', () => {
  it('arrives yellow when deliveryFailed=1, otherwise nothing', () => {
    expect(initialVerifyBanner(true)).toBe('delivery');
    expect(initialVerifyBanner(false)).toBe('none');
  });
});

describe('T30 readErrorCode', () => {
  it('reads the discriminator from a body', () => {
    expect(readErrorCode({ errorCode: 'RESEND_COOLDOWN' })).toBe('RESEND_COOLDOWN');
  });

  it('returns null for missing / non-string / non-object bodies', () => {
    expect(readErrorCode({})).toBeNull();
    expect(readErrorCode({ errorCode: 123 })).toBeNull();
    expect(readErrorCode(null)).toBeNull();
    expect(readErrorCode('nope')).toBeNull();
    expect(readErrorCode(undefined)).toBeNull();
  });
});

describe('T30 verify-email translations', () => {
  it('verifyEmailResendCooldown carries de + en with a {time} placeholder', () => {
    expect(TRANSLATIONS.verifyEmailResendCooldown.de).toBe(
      'Du kannst in {time} einen neuen Code anfordern.',
    );
    expect(TRANSLATIONS.verifyEmailResendCooldown.en).toBe(
      'You can request a new code in {time}.',
    );
    expect(TRANSLATIONS.verifyEmailResendCooldown.de).toContain('{time}');
    expect(TRANSLATIONS.verifyEmailResendCooldown.en).toContain('{time}');
  });

  it('verifyEmailDeliveryFailed carries de + en', () => {
    expect(TRANSLATIONS.verifyEmailDeliveryFailed.de.length).toBeGreaterThan(0);
    expect(TRANSLATIONS.verifyEmailDeliveryFailed.en.length).toBeGreaterThan(0);
  });

  it('keeps the existing too-many-times copy the plain 429 uses', () => {
    expect(BASE_TRANSLATIONS.verifyEmailTooManyRequests.de).toContain('zu oft');
    expect(BASE_TRANSLATIONS.verifyEmailTooManyRequests.en).toContain('too many times');
  });
});
