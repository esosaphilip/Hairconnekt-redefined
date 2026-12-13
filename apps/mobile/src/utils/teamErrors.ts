// apps/mobile/src/utils/teamErrors.ts
// Maps backend team-mode errors to a stable { code, message } shape the UI can branch on.
import { ApiError } from '../services/apiClient';
import { mapHttpError } from './error-messages';
import type {
  SlotAlternative,
  StaffBookingSummary,
  TeamErrorCode,
} from '../types/team';

export interface TeamError {
  code: TeamErrorCode;
  message: string;
  bookings?: StaffBookingSummary[];
  alternatives?: SlotAlternative[];
}

const OPERATOR_CODES: readonly TeamErrorCode[] = [
  'FEATURE_DISABLED',
  'STAFF_HAS_FUTURE_BOOKINGS',
  'SLOT_TAKEN',
  'STAFF_NOT_AVAILABLE',
  'NO_STAFF_AVAILABLE',
  'BOOKING_CHANGED',
];

const isOperatorCode = (value: unknown): value is TeamErrorCode =>
  typeof value === 'string' &&
  (OPERATOR_CODES as readonly string[]).includes(value);

const messageFrom = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first = value.find((entry) => typeof entry === 'string');
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
};

const bodyOf = (err: ApiError): Record<string, unknown> => {
  const body = err.body;
  if (typeof body === 'object' && body !== null) {
    return body as Record<string, unknown>;
  }
  return {};
};

/**
 * Normalizes any thrown value from a team-mode request into a {@link TeamError}.
 * Never throws; unknown inputs fall back to code `UNKNOWN`.
 */
export function parseTeamError(err: unknown): TeamError {
  if (err instanceof ApiError) {
    if (err.status === 0 || err.status === 408) {
      // Never surface the raw (English) transport message; localize from the status.
      return { code: 'NETWORK', message: mapHttpError(err.status) };
    }

    const body = bodyOf(err);
    const errorCode = body.errorCode;

    if (isOperatorCode(errorCode)) {
      const result: TeamError = {
        code: errorCode,
        message: messageFrom(body.message) ?? err.message,
      };
      if (Array.isArray(body.bookings)) {
        result.bookings = body.bookings as StaffBookingSummary[];
      }
      if (Array.isArray(body.alternatives)) {
        result.alternatives = body.alternatives as SlotAlternative[];
      }
      return result;
    }

    if (err.status === 400) {
      return {
        code: 'VALIDATION',
        message: messageFrom(body.message) ?? err.message,
      };
    }

    return { code: 'UNKNOWN', message: mapHttpError(err.status) };
  }

  // Never call String(err): it throws for a null-prototype object. Localize instead.
  return { code: 'UNKNOWN', message: mapHttpError() };
}
