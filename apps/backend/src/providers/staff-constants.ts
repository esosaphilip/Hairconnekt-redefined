import { ProviderType } from '../entities/provider.entity';

/** Allowed absence reasons (spec 1.0.7 §1.4). */
export const ABSENCE_REASONS = ['Urlaub', 'Krank', 'Sonstiges'] as const;
export type AbsenceReason = (typeof ABSENCE_REASONS)[number];

/** Provider types that can run a team (spec 1.0.7 §0). */
export const TEAM_PROVIDER_TYPES: ProviderType[] = [ProviderType.SALON, ProviderType.BARBER];

/**
 * Fix HAI-9 #9: staff writes and salon-hours changes must run one at a time. Every such
 * write takes `pg_advisory_xact_lock(hashtext(staffHoursLockKey(providerId)))` first, so
 * all three places (staff create, staff update, salon-hours save + clipping) must use this
 * exact key.
 */
export function staffHoursLockKey(providerId: string): string {
  return `staff-hours|${providerId}`;
}

/**
 * HAI-13 Fix 2: ONE key builder for the provider-day advisory lock. Booking create
 * (`acquireProviderDayXactLock`) and `createAbsence` must both take exactly this key, so an
 * absence and a booking for the same provider and day can never run at the same time. Do
 * not hand-write the `${providerId}|${date}` string anywhere else.
 *
 * HAI-14 Fix 23: the provider id is lower-cased so an upper-case spelling takes the exact
 * same lock as the lower-case one (UUIDs are case-insensitive, advisory lock keys are not).
 */
export function providerDayLockKey(providerId: string, date: string): string {
  return `${providerId.toLowerCase()}|${date}`;
}
