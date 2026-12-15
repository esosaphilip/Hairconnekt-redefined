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
 * How to label the person on a booking: the resolved name, the "assigned by the salon"
 * placeholder for team providers, or nothing for classic providers.
 */
export function bookingStaffDisplay(input: {
  staff: { displayName: string | null } | null;
  provider: { providerType: ProviderType } | null;
}): BookingStaffDisplay {
  if (input.staff?.displayName) {
    return { kind: 'name', name: input.staff.displayName };
  }
  const providerType = input.provider?.providerType;
  if (providerType && (TEAM_PROVIDER_TYPES as readonly string[]).includes(providerType)) {
    return { kind: 'assigned' };
  }
  return { kind: 'none' };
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
