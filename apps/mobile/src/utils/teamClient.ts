// apps/mobile/src/utils/teamClient.ts
// 1.0.7 Salon — pure client-side helpers for the team booking flow.
// Kept free of React/RN imports so the whole flow can be unit-tested without rendering.
import type { ProviderType } from '@hairconnekt/types';
import type { Lang } from '@/contexts/LanguageContext';
import { formatShortDate } from './teamFormat';
import type { SlotAlternative } from '@/types/team';

/**
 * Provider types that can run in team mode. Mirrors the backend
 * `TEAM_PROVIDER_TYPES = [SALON, BARBER]` (apps/backend/src/providers/staff-constants.ts).
 */
export const TEAM_PROVIDER_TYPES = ['salon', 'barber'] as const satisfies readonly ProviderType[];

export type BookingStep = 'services' | 'staff' | 'datetime' | 'details' | 'confirmation';

export interface StepPlan {
  /** True for salon/barber in team mode. */
  team: boolean;
  /** "Schritt x von y" denominator (4 classic, 5 team, 4 when the person step is skipped). */
  totalSteps: number;
  /** Ordered list of steps that actually appear in this flow. */
  steps: BookingStep[];
  /** True only when the person step is shown (team + 2 or more people offering). */
  hasStaffStep: boolean;
  /** True when the person step is omitted because exactly one person offers the services. */
  staffStepSkipped: boolean;
  /** True when nobody in the team offers the selected services (screen 18). */
  noneOffers: boolean;
  /** The single person carried forward when the person step is skipped. */
  skippedStaffId: string | null;
}

const FOUR_STEP: BookingStep[] = ['services', 'datetime', 'details', 'confirmation'];
const FIVE_STEP: BookingStep[] = ['services', 'staff', 'datetime', 'details', 'confirmation'];

/**
 * Decides the shape of the booking flow from the provider's team mode and the people
 * who offer the selected services. Classic providers keep the existing 4-step flow.
 */
export function buildStepPlan(input: {
  teamMode: boolean;
  offeringStaffIds: string[];
}): StepPlan {
  if (!input.teamMode) {
    return {
      team: false,
      totalSteps: 4,
      steps: [...FOUR_STEP],
      hasStaffStep: false,
      staffStepSkipped: false,
      noneOffers: false,
      skippedStaffId: null,
    };
  }

  const offering = input.offeringStaffIds;

  if (offering.length === 0) {
    // Nobody offers the combination → screen 18, still counted as step 2 of 5.
    return {
      team: true,
      totalSteps: 5,
      steps: [...FIVE_STEP],
      hasStaffStep: false,
      staffStepSkipped: false,
      noneOffers: true,
      skippedStaffId: null,
    };
  }

  if (offering.length === 1) {
    // Exactly one person → skip the person step, carry their id forward.
    return {
      team: true,
      totalSteps: 4,
      steps: [...FOUR_STEP],
      hasStaffStep: false,
      staffStepSkipped: true,
      noneOffers: false,
      skippedStaffId: offering[0],
    };
  }

  return {
    team: true,
    totalSteps: 5,
    steps: [...FIVE_STEP],
    hasStaffStep: true,
    staffStepSkipped: false,
    noneOffers: false,
    skippedStaffId: null,
  };
}

/** "Schritt x von y" for a stage, or null when the stage has no counter. */
export function stepCounterFor(plan: StepPlan, stage: BookingStep): { number: number; total: number } | null {
  if (stage === 'confirmation') return null;
  const index = plan.steps.indexOf(stage);
  if (index === -1) return null;
  return { number: index + 1, total: plan.totalSteps };
}

/**
 * Resolves the staff id a booking/slots request should carry. Classic never resolves one;
 * a team booking carries the explicit pick, or the single person when the step was skipped.
 */
export function resolveBookingStaffId(plan: StepPlan, pickedStaffId: string | null): string | null {
  if (!plan.team) return null;
  if (plan.noneOffers) return null;
  if (plan.staffStepSkipped) return plan.skippedStaffId;
  return pickedStaffId;
}

export interface SlotsQueryOptions {
  serviceIds?: string[];
  staffId?: string;
}

/** Query options for `getSlots` — always scoped to the selected services in every mode. */
export function slotsOptionsFor(
  plan: StepPlan,
  serviceIds: string[],
  pickedStaffId: string | null,
): SlotsQueryOptions {
  const options: SlotsQueryOptions = {};
  if (serviceIds.length > 0) {
    options.serviceIds = serviceIds;
  }
  const staffId = resolveBookingStaffId(plan, pickedStaffId);
  if (staffId) {
    options.staffId = staffId;
  }
  return options;
}

/** The `staffId` field for the `createBooking` payload, or `{}` when it must be omitted. */
export function createBookingStaffField(
  plan: StepPlan,
  pickedStaffId: string | null,
): { staffId?: string } {
  const staffId = resolveBookingStaffId(plan, pickedStaffId);
  return staffId ? { staffId } : {};
}

export type BookingStaffDisplay =
  | { kind: 'name'; name: string }
  | { kind: 'assigned' }
  | { kind: 'none' };

/**
 * How to label the person on a booking. A resolved `staff` always wins (its name is shown).
 * "Teammitglied – wird vom Salon zugeteilt" is a team-flow placeholder only, so it is shown
 * solely when `teamMode` is set. Classic bookings (and Meine Termine / appointment detail,
 * which never know the flow) show nothing when no person is resolved.
 */
export function bookingStaffDisplay(input: {
  staff: { displayName: string | null } | null;
  teamMode?: boolean;
}): BookingStaffDisplay {
  if (input.staff?.displayName) {
    return { kind: 'name', name: input.staff.displayName };
  }
  if (input.teamMode) {
    return { kind: 'assigned' };
  }
  return { kind: 'none' };
}

export interface BookingDetailsPathInput {
  providerId?: string;
  selectedServiceIds?: string;
  totalPrice?: string;
  date?: string;
  time?: string;
  /** True only for the team flow; adds `teamMode=1`. */
  teamMode?: boolean;
  staffId?: string;
  staffName?: string;
  totalSteps?: number;
  /** Comma-separated service names carried between the booking steps (team flow). */
  serviceNames?: string;
  /** Total duration carried between the booking steps (team flow). */
  totalDuration?: string;
}

/** The booking stages that are reachable as their own route. */
export type BookingStepRoute = 'services' | 'staff' | 'datetime' | 'details';

export interface BookingStepPathInput extends BookingDetailsPathInput {
  /** True when nobody in the team offers the services (staff step screen 18). */
  noneOffers?: boolean;
  /** Cache-buster so returning to the date & time step re-loads the slots (BUG-113). */
  refresh?: string;
}

/**
 * One builder for every booking step route. The booking screens are registered as hidden
 * tab screens, so `router.back()` leaves the flow — the back buttons must navigate to the
 * previous step explicitly, keeping provider, services, price and every team param.
 * Next-free-day params (`date` / `time`) are only ever used by the details step.
 */
export function buildBookingStepPath(
  step: BookingStepRoute,
  input: BookingStepPathInput,
): string {
  const params = new URLSearchParams();
  if (input.providerId) params.set('providerId', input.providerId);
  if (input.selectedServiceIds) params.set('selectedServiceIds', input.selectedServiceIds);
  if (input.totalPrice) params.set('totalPrice', input.totalPrice);
  if (input.date) params.set('date', input.date);
  if (input.time) params.set('time', input.time);
  if (input.teamMode) params.set('teamMode', '1');
  if (input.staffId) params.set('staffId', input.staffId);
  if (input.staffName) params.set('staffName', input.staffName);
  if (input.totalSteps) params.set('totalSteps', String(input.totalSteps));
  if (input.serviceNames) params.set('serviceNames', input.serviceNames);
  if (input.totalDuration) params.set('totalDuration', input.totalDuration);
  if (input.refresh) params.set('refresh', input.refresh);
  if (step === 'staff') params.set('noneOffers', input.noneOffers ? '1' : '0');
  const query = params.toString();
  return `/(client)/booking/${step}${query ? '?' + query : ''}`;
}

/**
 * The `/booking/details` route, shared by the login redirect (both the pre-flight and the
 * 401/403 catch) and the "slot taken" alternative picker, so a guest who logs in mid-flow
 * keeps their chosen person (`teamMode` / `staffId` / `staffName` / `totalSteps`).
 */
export function buildBookingDetailsPath(input: BookingDetailsPathInput): string {
  return buildBookingStepPath('details', input);
}

/**
 * Keeps the picked person only while they are still in the freshly loaded list; otherwise
 * resets to "Keine Präferenz" (null), so a person who no longer offers the services is dropped.
 */
export function reconcileStaffPick(
  pickedId: string | null,
  list: { id: string }[],
): string | null {
  if (pickedId === null) return null;
  return list.some((member) => member.id === pickedId) ? pickedId : null;
}

export interface SlotAlternativeOption {
  id: string;
  date: string;
  time: string;
  dateLabel: string;
}

/** Maps a 409 `alternatives` array to tappable options with a localized date label. */
export function mapSlotAlternatives(
  alternatives: SlotAlternative[] | null | undefined,
  lang: Lang,
): SlotAlternativeOption[] {
  if (!alternatives || alternatives.length === 0) return [];
  return alternatives.map((alternative) => ({
    id: `${alternative.date}_${alternative.time}`,
    date: alternative.date,
    time: alternative.time,
    dateLabel: formatShortDate(alternative.date, lang),
  }));
}

/** True when a day has no free starts and a later `nextAvailableDate` should be offered. */
export function shouldShowNextFreeDay(input: {
  availableSlotCount: number;
  nextAvailableDate: string | null | undefined;
  selectedDate: string;
}): boolean {
  if (input.availableSlotCount > 0) return false;
  if (!input.nextAvailableDate) return false;
  return input.nextAvailableDate !== input.selectedDate;
}
