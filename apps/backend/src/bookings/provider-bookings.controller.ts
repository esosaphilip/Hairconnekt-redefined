import {
  Controller,
  Post,
  Patch,
  Body,
  Param,
  UseGuards,
  Request,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { type Request as ExpressRequest } from 'express';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { EmailVerifiedGuard } from '../auth/guards/email-verified.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { UserThrottlerGuard } from '../auth/guards/user-throttler.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../entities/user.entity';
import { BookingsService } from './bookings.service';
import { ReassignBookingStaffDto } from './dto/reassign-booking-staff.dto';
import { BulkCompleteBookingsDto } from './dto/bulk-complete-bookings.dto';

type AuthRequest = ExpressRequest & { user: { sub?: string; id?: string; role?: string } };

/**
 * Owner booking-lifecycle endpoints (spec 1.0.7 §3.2/§3.3, HAI-14).
 * Mounted under `providers/me/bookings` so they never clash with the client/provider
 * `bookings` routes. `complete` is declared before the `:id/staff` param route.
 */
@Controller('providers/me/bookings')
export class ProviderBookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  @Post('complete')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard, RolesGuard, UserThrottlerGuard)
  @Roles(UserRole.PROVIDER)
  // HAI-16 §C.10: @nestjs/throttler v6 uses milliseconds — 30 requests per 60 s.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async bulkComplete(@Request() req: AuthRequest, @Body() dto: BulkCompleteBookingsDto) {
    return this.bookingsService.bulkCompleteBookings(req.user, dto);
  }

  @Patch(':id/staff')
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard, RolesGuard, UserThrottlerGuard)
  @Roles(UserRole.PROVIDER)
  // HAI-16 §C.10: @nestjs/throttler v6 uses milliseconds — 30 requests per 60 s.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async reassignStaff(
    @Request() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReassignBookingStaffDto,
  ) {
    return this.bookingsService.reassignBookingStaff(id, req.user, dto);
  }
}
