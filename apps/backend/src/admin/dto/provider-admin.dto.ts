import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';
import { ProviderStatus, ProviderType } from '../../entities/provider.entity';
import type { IdentityVerificationMethod } from './provider-identity-verification.dto';

export class ProviderAdminUserDto {
  @IsString()
  firstName: string;

  @IsString()
  lastName: string;

  @IsEmail()
  email: string;

  @IsOptional()
  @IsString()
  phone: string | null;

  @IsBoolean()
  isEmailVerified: boolean;
}

/** One row of the admin panel's read-only team table (HAI-23 / spec §7). */
export interface ProviderAdminTeamMemberDto {
  id: string;
  displayName: string;
  isOwner: boolean;
  isBookable: boolean;
  servicesCount: number;
  /** 3-state only — never the address itself. */
  emailStatus: 'none' | 'active' | 'off';
  upcomingBookingCount: number;
}

export class ProviderAdminDto {
  @IsUUID()
  id: string;

  @IsString()
  businessName: string;

  @IsString()
  providerType: ProviderType;

  @IsString()
  status: ProviderStatus;

  @IsString()
  city: string;

  @IsBoolean()
  hasIdDocument: boolean;

  @IsOptional()
  identityVerifiedAt: Date | null;

  @IsOptional()
  identityVerificationMethod: IdentityVerificationMethod | null;

  @IsOptional()
  ageConfirmedAt: Date | null;

  @IsOptional()
  @IsString()
  avatarUrl: string | null;

  @IsBoolean()
  isEmailVerified: boolean;

  /** Spec 1.0.7 §3.3: the per-provider auto-accept switch shown/edited in the admin panel. */
  @IsBoolean()
  autoAcceptBookings: boolean;

  user: ProviderAdminUserDto;

  @IsInt()
  @Min(0)
  servicesCount: number;

  @IsString()
  createdAt: string;

  /**
   * HAI-23: additive read-only team fields on the provider DETAIL response only
   * (set by the controller, not by `fromRaw`), so the list response is unchanged.
   */
  teamMode: boolean;

  team: ProviderAdminTeamMemberDto[];

  static fromRaw(row: any): ProviderAdminDto {
    const dto = new ProviderAdminDto();
    dto.id = row.id;
    dto.businessName = row.businessName;
    dto.providerType = row.providerType;
    dto.status = row.status;
    dto.city = row.city;
    dto.hasIdDocument = Boolean(row.idDocumentUrl);
    dto.identityVerifiedAt = row.identityVerifiedAt ? new Date(row.identityVerifiedAt) : null;
    dto.identityVerificationMethod = row.identityVerificationMethod ?? null;
    dto.ageConfirmedAt = row.ageConfirmedAt ? new Date(row.ageConfirmedAt) : null;
    dto.avatarUrl = row.avatarUrl ?? null;
    dto.isEmailVerified = Boolean(row.userIsEmailVerified);
    dto.autoAcceptBookings = Boolean(row.autoAcceptBookings);
    dto.servicesCount = Number(row.servicesCount ?? 0);
    dto.createdAt = new Date(row.createdAt).toISOString();

    const user = new ProviderAdminUserDto();
    user.firstName = row.userFirstName;
    user.lastName = row.userLastName;
    user.email = row.userEmail;
    user.phone = row.userPhone ?? null;
    user.isEmailVerified = Boolean(row.userIsEmailVerified);

    dto.user = user;
    return dto;
  }
}
