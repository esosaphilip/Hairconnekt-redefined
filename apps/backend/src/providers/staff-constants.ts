import { ProviderType } from '../entities/provider.entity';

/** Allowed absence reasons (spec 1.0.7 §1.4). */
export const ABSENCE_REASONS = ['Urlaub', 'Krank', 'Sonstiges'] as const;
export type AbsenceReason = (typeof ABSENCE_REASONS)[number];

/** Provider types that can run a team (spec 1.0.7 §0). */
export const TEAM_PROVIDER_TYPES: ProviderType[] = [ProviderType.SALON, ProviderType.BARBER];
