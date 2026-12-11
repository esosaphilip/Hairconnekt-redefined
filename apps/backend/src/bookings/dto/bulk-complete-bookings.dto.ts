import { ArrayNotEmpty, IsArray, IsUUID } from 'class-validator';
import { Transform } from 'class-transformer';

/** HAI-14: `POST /providers/me/bookings/complete` — complete many bookings in one call. */
export class BulkCompleteBookingsDto {
  @Transform(({ value }) =>
    Array.isArray(value) && typeof value[0] === 'string'
      ? value.map((v: string) => v.toLowerCase())
      : value,
  )
  @IsArray()
  @ArrayNotEmpty()
  @IsUUID('all', { each: true })
  bookingIds: string[];
}
