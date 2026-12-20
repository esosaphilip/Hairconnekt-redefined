import { Provider, ProviderStatus } from '../entities/provider.entity';

export function isPublicProviderStatus(status: unknown): boolean {
  return status === ProviderStatus.APPROVED;
}

export const PUBLIC_PROVIDER_PROFILE_KEYS = [
  'id',
  'userId',
  'providerType',
  'businessName',
  'bio',
  'city',
  'serviceRadius',
  'languages',
  'cancellationPolicy',
  'avgRating',
  'totalReviews',
  'isOnline',
  'experienceYears',
  'avatarUrl',
  'startingPrice',
  'distanceKm',
  'isVerified',
  // Spec 1.0.7 §3.3: whether new bookings are confirmed automatically.
  'autoAcceptBookings',
  // Spec 1.0.7 §2 (rule 8): additive team fields, only meaningful for salon/barber in team mode.
  'teamMode',
  'team',
] as const;

/** A publicly visible team member (spec 1.0.7 §2 rule 8). Never exposes email/isOwner. */
export interface PublicTeamMember {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  serviceNames: string[];
  /** Fix 6 (HAI-11): current absence or the next one within 30 days, else null. */
  absence: { startDate: string; endDate: string } | null;
}

export function toPublicProviderProfile(
  provider: Provider,
  computed: {
    startingPrice: number | null;
    distanceKm: number | null;
    teamMode?: boolean;
    team?: PublicTeamMember[];
  },
): Record<(typeof PUBLIC_PROVIDER_PROFILE_KEYS)[number], unknown> {
  return {
    id: provider.id,
    // TEMPORARY (BUG-059 phase 2): live app 1.0.5 starts chats with provider.userId. Remove after chat-by-provider-id ships and old app versions are gone.
    userId: provider.userId,
    providerType: provider.providerType,
    businessName: provider.businessName,
    bio: provider.bio,
    city: provider.city,
    serviceRadius: provider.serviceRadius,
    languages: provider.languages,
    cancellationPolicy: provider.cancellationPolicy,
    avgRating: provider.avgRating,
    totalReviews: provider.totalReviews,
    isOnline: provider.isOnline,
    experienceYears: provider.experienceYears,
    avatarUrl: provider.avatarUrl,
    startingPrice: computed.startingPrice,
    distanceKm: computed.distanceKm,
    isVerified: provider.identityVerifiedAt != null,
    autoAcceptBookings: provider.autoAcceptBookings,
    teamMode: computed.teamMode ?? false,
    team: computed.team ?? [],
  };
}
