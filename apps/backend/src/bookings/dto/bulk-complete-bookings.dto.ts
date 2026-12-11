import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsUUID } from 'class-validator';
import { Transform } from 'class-transformer';

/** HAI-14: `POST /providers/me/bookings/complete` — complete many bookings in one call. */
export class BulkCompleteBookingsDto {
  // HAI-16 §C.12: lower-case only the string entries; anything else is left untouched so
  // `@IsUUID` can reject it with a 400 instead of the transform throwing a 500.
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v) => (typeof v === 'string' ? v.toLowerCase() : v))
      : value,
  )
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(50) // HAI-16 §C.11: 51+ ids are rejected with a 400.
  @IsUUID('all', { each: true })
  bookingIds: string[];
}
