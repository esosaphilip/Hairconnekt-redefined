import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import { Throttle, minutes } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { EmailVerifiedGuard } from '../auth/guards/email-verified.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User, UserRole as Role } from '../entities/user.entity';
import { StaffService } from './staff.service';
import { CreateStaffDto, UpdateStaffDto, CreateStaffAbsenceDto } from './dto/staff.dto';

/**
 * Owner team-management endpoints (spec 1.0.7 §3.1).
 * Mounted under the existing `providers` prefix; provider resolved by `userId` as today.
 * The feature switch is enforced inside `StaffService` (403 FEATURE_DISABLED) for
 * every route except `setup-status`.
 */
@Controller('providers')
export class StaffController {
  constructor(private readonly staffService: StaffService) {}

  @Get('me/staff')
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard, RolesGuard)
  @Roles(Role.PROVIDER)
  async listStaff(@CurrentUser() user: User) {
    return this.staffService.listStaff(user.id);
  }

  @Post('me/staff')
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard, RolesGuard)
  @Roles(Role.PROVIDER)
  async createStaff(@CurrentUser() user: User, @Body() dto: CreateStaffDto) {
    return this.staffService.createStaff(user.id, dto);
  }

  @Patch('me/staff/:id')
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard, RolesGuard)
  @Roles(Role.PROVIDER)
  async updateStaff(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) staffId: string,
    @Body() dto: UpdateStaffDto,
  ) {
    return this.staffService.updateStaff(user.id, staffId, dto);
  }

  @Delete('me/staff/:id')
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard, RolesGuard)
  @Roles(Role.PROVIDER)
  async deleteStaff(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) staffId: string,
  ) {
    return this.staffService.deleteStaff(user.id, staffId);
  }

  @Post('me/staff/:id/absences')
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard, RolesGuard)
  @Roles(Role.PROVIDER)
  async createAbsence(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) staffId: string,
    @Body() dto: CreateStaffAbsenceDto,
  ) {
    return this.staffService.createAbsence(user.id, staffId, dto);
  }

  @Delete('me/staff/:id/absences/:blockId')
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard, RolesGuard)
  @Roles(Role.PROVIDER)
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteAbsence(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) staffId: string,
    @Param('blockId', ParseUUIDPipe) blockId: string,
  ) {
    return this.staffService.deleteAbsence(user.id, staffId, blockId);
  }

  @Get('me/setup-status')
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard, RolesGuard)
  @Roles(Role.PROVIDER)
  async getSetupStatus(@CurrentUser() user: User) {
    return this.staffService.getSetupStatus(user.id);
  }

  /**
   * Public team list (spec 1.0.7 §3.4). Declared LAST so the `:id` param does not
   * shadow the `me/*` routes above (same routing architecture KI as ProvidersController).
   */
  @Get(':id/staff')
  @Throttle({ default: { limit: 60, ttl: minutes(1) } })
  async listPublicStaff(
    @Param('id', ParseUUIDPipe) providerId: string,
    @Query('serviceIds') serviceIds?: string,
  ) {
    return this.staffService.listPublicStaff(
      providerId,
      this.staffService.parseServiceIdsParam(serviceIds),
    );
  }
}
