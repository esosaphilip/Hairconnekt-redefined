import { IsUUID } from 'class-validator';
import { Transform } from 'class-transformer';

/** HAI-14: `PATCH /providers/me/bookings/:id/staff` — move a booking to another person. */
export class ReassignBookingStaffDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID()
  staffId: string;
}
