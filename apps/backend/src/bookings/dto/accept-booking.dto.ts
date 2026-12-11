import { IsUUID, IsOptional } from 'class-validator';
import { Transform } from 'class-transformer';

/**
 * HAI-14: provider accept may name the team member explicitly. Omitted → the booking's
 * current person is kept when still free, otherwise re-picked by rule 3. Classic
 * providers ignore it.
 */
export class AcceptBookingDto {
  // Same normalisation as create: either spelling selects the same person.
  @Transform(({ value }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID()
  @IsOptional()
  staffId?: string;
}
