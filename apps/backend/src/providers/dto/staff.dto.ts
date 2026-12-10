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
  MaxLength,
  Min,
  Max,
  ValidateNested,
} from 'class-validator';
import { ABSENCE_REASONS } from '../staff-constants';

/** Trims an "HH:mm" / "HH:mm:ss" string to "HH:mm". Same behaviour as AvailabilityDayDto. */
const toHhMm = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const m = value.match(/^(\d{2}:\d{2})(:\d{2})?$/);
  return m ? m[1] : value;
};

/** Empty / whitespace-only strings become undefined so @IsOptional() skips them. */
const emptyToUndefined = ({ value }: { value: unknown }) => {
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
};

export class StaffScheduleDayDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  dayOfWeek: number;

  @Type(() => Boolean)
  @IsBoolean()
  isOpen: boolean;

  @IsOptional()
  @Transform(toHhMm)
  @IsString()
  @MaxLength(5)
  openTime?: string;

  @IsOptional()
  @Transform(toHhMm)
  @IsString()
  @MaxLength(5)
  closeTime?: string;
}

export class CreateStaffDto {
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
  @Type(() => Boolean)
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
  @Type(() => Boolean)
  @IsBoolean()
  isOwner?: boolean;
}

export class UpdateStaffDto {
  @IsOptional()
  @IsString()
  @Length(1, 60, { message: 'Der Name muss 1 bis 60 Zeichen lang sein.' })
  displayName?: string;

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
  @Type(() => Boolean)
  @IsBoolean()
  emailConsent?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Bitte wähle mindestens einen Service aus.' })
  @IsUUID('4', { each: true })
  serviceIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayUnique((day: StaffScheduleDayDto) => day.dayOfWeek, {
    message: 'Jeder Wochentag darf nur einmal vorkommen.',
  })
  @ValidateNested({ each: true })
  @Type(() => StaffScheduleDayDto)
  schedule?: StaffScheduleDayDto[];

  @IsOptional()
  @Type(() => Boolean)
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
