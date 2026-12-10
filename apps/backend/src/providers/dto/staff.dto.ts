import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
  Max,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ABSENCE_REASONS } from '../staff-constants';

/** Trims an "HH:mm" / "HH:mm:ss" string to "HH:mm". Same behaviour as AvailabilityDayDto. */
const toHhMm = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const m = value.match(/^(\d{2}:\d{2})(:\d{2})?$/);
  return m ? m[1] : value;
};

/** Fix HAI-9 #4: a clock value must be a real wall-clock time ("24:00" / "09:60" / "9:00" are 400). */
const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Trimmed before validation, so a whitespace-only name is empty (fix HAI-9 #5). */
const trimmed = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  return value.trim();
};

/** Empty / whitespace-only strings become undefined so @IsOptional() skips them. */
const emptyToUndefined = ({ value }: { value: unknown }) => {
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
};

/** Empty / whitespace-only strings become null, so PATCH can clear a value (fix HAI-9 #7). */
const emptyToNull = ({ value }: { value: unknown }) => {
  if (typeof value === 'string' && value.trim() === '') return null;
  return value;
};

export class StaffScheduleDayDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  dayOfWeek: number;

  @IsBoolean()
  isOpen: boolean;

  @IsOptional()
  @Transform(toHhMm)
  @Matches(HH_MM, {
    message: 'Die Uhrzeit muss im Format HH:mm zwischen 00:00 und 23:59 liegen.',
  })
  openTime?: string;

  @IsOptional()
  @Transform(toHhMm)
  @Matches(HH_MM, {
    message: 'Die Uhrzeit muss im Format HH:mm zwischen 00:00 und 23:59 liegen.',
  })
  closeTime?: string;
}

export class CreateStaffDto {
  @Transform(trimmed)
  @IsString()
  @Length(1, 60, { message: 'Der Name muss 1 bis 60 Zeichen lang sein.' })
  displayName: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  avatarUrl?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEmail({}, { message: 'Bitte gib eine gültige E-Mail-Adresse ein.' })
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @IsBoolean()
  emailConsent?: boolean;

  @IsArray()
  @ArrayMinSize(1, { message: 'Bitte wähle mindestens einen Service aus.' })
  @IsUUID('4', { each: true })
  serviceIds: string[];

  @IsArray()
  @ArrayUnique((day: StaffScheduleDayDto) => day.dayOfWeek, {
    message: 'Jeder Wochentag darf nur einmal vorkommen.',
  })
  @ValidateNested({ each: true })
  @Type(() => StaffScheduleDayDto)
  schedule: StaffScheduleDayDto[];

  @IsOptional()
  @IsBoolean()
  isOwner?: boolean;
}

export class UpdateStaffDto {
  /** Fix HAI-9 #8: `null` is not a valid way to "unset" a non-nullable field. */
  @ValidateIf((o: UpdateStaffDto) => o.displayName !== undefined)
  @Transform(trimmed)
  @IsString()
  @Length(1, 60, { message: 'Der Name muss 1 bis 60 Zeichen lang sein.' })
  displayName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  avatarUrl?: string | null;

  /** Fix HAI-9 #7: "" (or null) clears the e-mail; omitting the field keeps it. */
  @IsOptional()
  @Transform(emptyToNull)
  @IsEmail({}, { message: 'Bitte gib eine gültige E-Mail-Adresse ein.' })
  @MaxLength(254)
  email?: string | null;

  @ValidateIf((o: UpdateStaffDto) => o.emailConsent !== undefined)
  @IsBoolean()
  emailConsent?: boolean;

  @ValidateIf((o: UpdateStaffDto) => o.serviceIds !== undefined)
  @IsArray()
  @ArrayMinSize(1, { message: 'Bitte wähle mindestens einen Service aus.' })
  @IsUUID('4', { each: true })
  serviceIds?: string[];

  @ValidateIf((o: UpdateStaffDto) => o.schedule !== undefined)
  @IsArray()
  @ArrayUnique((day: StaffScheduleDayDto) => day.dayOfWeek, {
    message: 'Jeder Wochentag darf nur einmal vorkommen.',
  })
  @ValidateNested({ each: true })
  @Type(() => StaffScheduleDayDto)
  schedule?: StaffScheduleDayDto[];

  @ValidateIf((o: UpdateStaffDto) => o.isBookable !== undefined)
  @IsBoolean()
  isBookable?: boolean;
}

export class CreateStaffAbsenceDto {
  @IsDateString()
  startDate: string;

  @IsDateString()
  endDate: string;

  @IsIn(ABSENCE_REASONS, {
    message: 'Grund muss einer von: Urlaub, Krank, Sonstiges sein.',
  })
  reason: string;
}
