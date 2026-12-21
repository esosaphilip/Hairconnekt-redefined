import { IsUUID, IsArray, ArrayNotEmpty, IsString, IsBoolean, IsOptional, Matches, MaxLength, ValidateIf, IsNotEmpty } from 'class-validator';
import { Transform } from 'class-transformer';

export class CreateBookingDto {
  @IsUUID()
  providerId: string;

  // HAI-55: an empty list would pass the ownership count check (0 = 0) and, with
  // auto-accept, create a CONFIRMED booking with no service — revealing the salon's
  // exact address. Require at least one service id.
  @IsArray()
  @ArrayNotEmpty()
  @IsUUID('all', { each: true })
  serviceIds: string[];

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'scheduledDate must be in YYYY-MM-DD format' })
  scheduledDate: string;

  @IsString()
  @Matches(/^\d{2}:\d{2}$/, { message: 'scheduledTime must be in HH:MM format' })
  scheduledTime: string;

  @IsBoolean()
  isMobile: boolean;

  /** Spec 1.0.7 §3.3 — optional preferred team member; ignored for classic providers. */
  // Fix HAI-12 #7: normalise to lower case so either spelling selects the same person.
  @Transform(({ value }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID()
  @IsOptional()
  staffId?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  clientNotes?: string;

  @ValidateIf((o: CreateBookingDto) => o.isMobile === true || (typeof o.addressId === 'string' && o.addressId.length > 0))
  @IsNotEmpty({ message: 'addressId ist erforderlich für mobile Buchungen.' })
  @IsUUID('4', { message: 'addressId muss eine gültige UUID sein.' })
  addressId?: string;
}

