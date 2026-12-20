import {
  Controller, Get, Patch, Param, Delete,
  UseGuards, ParseUUIDPipe, Query, Body,
  BadRequestException,
  NotFoundException,
  Res,
  Req,
  Logger,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { EmailVerifiedGuard } from '../auth/guards/email-verified.guard';
import { AdminGuard } from '../auth/guards/admin.guard';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Provider, ProviderStatus } from '../entities/provider.entity';
import { User } from '../entities/user.entity';
import { Service } from '../entities/service.entity';
import { ProviderAdminDto } from './dto/provider-admin.dto';
import { ProviderStatusReasonDto } from './dto/provider-status-reason.dto';
import { ProviderAutoAcceptDto } from './dto/provider-auto-accept.dto';
import { ProviderIdentityVerificationDto } from './dto/provider-identity-verification.dto';
import { NotificationsService } from '../notifications/notifications.service';
import type { Request, Response } from 'express';
import { R2Service } from '../common/storage/r2.service';
import { AuditService } from '../audit/audit.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { StaffService } from '../providers/staff.service';

type AuthRequest = Request & { user: { sub?: string; id?: string; role?: string } };

@Controller('admin/providers')
@UseGuards(JwtAuthGuard, EmailVerifiedGuard, AdminGuard)
export class AdminProvidersController {
  private readonly logger = new Logger(AdminProvidersController.name);

  constructor(
    @InjectRepository(Provider)
    private readonly providerRepo: Repository<Provider>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly notificationsService: NotificationsService,
    private readonly r2Service: R2Service,
    private readonly auditService: AuditService,
    private readonly staffService: StaffService,
  ) {}

  private async assertUserEmailVerified(userId: string) {
    const u = await this.userRepo.findOne({
      where: { id: userId },
      select: ['id', 'isEmailVerified'],
    });
    if (!u || u.isEmailVerified !== true) {
      throw new BadRequestException(
        'Anbieter kann nicht freigegeben werden: E-Mail-Adresse des Nutzers wurde noch nicht bestätigt.',
      );
    }
  }

  private isProtectedAddress(provider: Provider) {
    const street = provider.street?.trim().toLowerCase();
    const city = provider.city?.trim().toLowerCase();
    const postalCode = provider.postalCode?.trim();

    return (
      street === 'mühlenweg' ||
      (city === 'wuppertal' && postalCode === '42275')
    );
  }

  @Get()
  async findAll(@Query('status') status?: string) {
    const parsedStatus = this.parseStatus(status);

    const qb = this.providerRepo
      .createQueryBuilder('provider')
      .leftJoin('provider.user', 'user')
      .leftJoin(Service, 'service', 'service.providerId = provider.id')
      .select('provider.id', 'id')
      .addSelect('provider.businessName', 'businessName')
      .addSelect('provider.providerType', 'providerType')
      .addSelect('provider.status', 'status')
      .addSelect('provider.city', 'city')
      .addSelect('provider.idDocumentUrl', 'idDocumentUrl')
      .addSelect('provider.identityVerifiedAt', 'identityVerifiedAt')
      .addSelect('provider.identityVerificationMethod', 'identityVerificationMethod')
      .addSelect('provider.ageConfirmedAt', 'ageConfirmedAt')
      .addSelect('provider.avatarUrl', 'avatarUrl')
      .addSelect('provider.createdAt', 'createdAt')
      .addSelect('user.firstName', 'userFirstName')
      .addSelect('user.lastName', 'userLastName')
      .addSelect('user.email', 'userEmail')
      .addSelect('user.phone', 'userPhone')
      .addSelect('user.isEmailVerified', 'userIsEmailVerified')
      .addSelect('provider.autoAcceptBookings', 'autoAcceptBookings')
      .addSelect('COUNT(service.id)', 'servicesCount')
      .groupBy('provider.id')
      .addGroupBy('user.id')
      .orderBy('provider.createdAt', 'DESC');

    if (parsedStatus) {
      qb.where('provider.status = :status', { status: parsedStatus });
    }

    const rows = await qb.getRawMany();
    return rows.map(ProviderAdminDto.fromRaw);
  }

  @Get('geocoding/report')
  async getGeocodingReport() {
    const providers = await this.providerRepo.find({
      order: { createdAt: 'ASC' },
      select: {
        id: true,
        businessName: true,
        street: true,
        houseNumber: true,
        city: true,
        postalCode: true,
        lat: true,
        lng: true,
      },
    });

    const geocoded = providers.filter(
      (provider) => provider.lat !== null && provider.lng !== null,
    );
    const missing = providers.filter(
      (provider) => provider.lat === null || provider.lng === null,
    );
    const protectedMissing = missing.filter((provider) =>
      this.isProtectedAddress(provider),
    );
    const actionableMissing = missing.filter(
      (provider) => !this.isProtectedAddress(provider),
    );

    return {
      summary: {
        totalProviders: providers.length,
        geocodedProviders: geocoded.length,
        missingCoordinateProviders: missing.length,
        protectedSkippedProviders: protectedMissing.length,
        actionableMissingProviders: actionableMissing.length,
      },
      missingDetails: missing.map((provider) => ({
        id: provider.id,
        businessName: provider.businessName,
        street: provider.street,
        houseNumber: provider.houseNumber,
        city: provider.city,
        postalCode: provider.postalCode,
        protected: this.isProtectedAddress(provider),
      })),
    };
  }

  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const row = await this.providerRepo
      .createQueryBuilder('provider')
      .leftJoin('provider.user', 'user')
      .leftJoin(Service, 'service', 'service.providerId = provider.id')
      .select('provider.id', 'id')
      .addSelect('provider.businessName', 'businessName')
      .addSelect('provider.providerType', 'providerType')
      .addSelect('provider.status', 'status')
      .addSelect('provider.city', 'city')
      .addSelect('provider.idDocumentUrl', 'idDocumentUrl')
      .addSelect('provider.identityVerifiedAt', 'identityVerifiedAt')
      .addSelect('provider.identityVerificationMethod', 'identityVerificationMethod')
      .addSelect('provider.ageConfirmedAt', 'ageConfirmedAt')
      .addSelect('provider.avatarUrl', 'avatarUrl')
      .addSelect('provider.createdAt', 'createdAt')
      .addSelect('user.firstName', 'userFirstName')
      .addSelect('user.lastName', 'userLastName')
      .addSelect('user.email', 'userEmail')
      .addSelect('user.phone', 'userPhone')
      .addSelect('user.isEmailVerified', 'userIsEmailVerified')
      .addSelect('provider.autoAcceptBookings', 'autoAcceptBookings')
      .addSelect('COUNT(service.id)', 'servicesCount')
      .where('provider.id = :id', { id })
      .groupBy('provider.id')
      .addGroupBy('user.id')
      .getRawOne();

    if (!row) throw new NotFoundException('Provider not found');
    const dto = ProviderAdminDto.fromRaw(row);
    // HAI-23: additive, read-only team view (reuses the ONE team-mode rule).
    const team = await this.staffService.getAdminTeam(dto.id);
    dto.teamMode = team.teamMode;
    dto.team = team.team;
    return dto;
  }

  @Get(':id/id-document')
  async getIdDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: User,
    @Req() req: AuthRequest,
    @Res() res: Response,
  ) {
    const provider = await this.providerRepo.findOne({
      where: { id },
      select: ['id', 'idDocumentUrl'],
    });
    if (!provider?.idDocumentUrl) {
      throw new NotFoundException('ID document not found');
    }

    const signedUrl = await this.r2Service.createSignedReadUrl(
      provider.idDocumentUrl,
      60,
    );
    await this.auditService.record({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: 'admin.provider.id_document_accessed',
      targetType: 'provider',
      targetId: provider.id,
      request: req,
      metadata: {
        documentKey: provider.idDocumentUrl,
        expiresInSeconds: 60,
      },
    });
    // The admin panel on the sibling subdomain (admin.hairconnekt.de) loads
    // this endpoint as an <img src> to render the provider ID document inline.
    // The default helmet() middleware sets Cross-Origin-Resource-Policy:
    // same-origin on every response, which causes Chrome to block the
    // cross-origin 302 to the API (api.hairconnekt.de). Relaxing the policy
    // to same-site on this single success path limits the response to any
    // origin within hairconnekt.de while every other route keeps the stricter
    // helmet default. Error paths (401 / 403 / 404) throw before reaching
    // this line and therefore retain helmet's same-origin.
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    return res.redirect(signedUrl);
  }

  @Patch(':id/approve')
  async approve(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: User,
    @Req() req: AuthRequest,
  ) {
    const provider = await this.providerRepo.findOne({
      where: { id },
      select: ['id', 'userId', 'status'],
    });
    if (!provider) throw new NotFoundException('Provider not found');

    await this.assertUserEmailVerified(provider.userId);

    const beforeState = { status: provider.status };

    try {
      const res = await this.providerRepo.update(id, { status: ProviderStatus.APPROVED });
      if (!res.affected) throw new NotFoundException('Provider not found');

      try {
        await this.notificationsService.sendToUser({
          userId: provider.userId,
          type: 'provider_approved',
          titleDe: 'Profil freigeschaltet! 🎉',
          titleEn: 'Profile Approved! 🎉',
          bodyDe: 'Dein HairConnekt-Profil wurde genehmigt. Du kannst jetzt Buchungen empfangen!',
          bodyEn: 'Your HairConnekt profile has been approved. You can now receive bookings!',
          data: { screen: '/(provider)/' },
        });
      } catch (error) {
        this.logger.warn(
          `Failed to notify approved provider ${provider.userId}: ${
            error instanceof Error ? error.message : 'Unknown error'
          }`,
        );
      }

      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.approve',
        targetType: 'provider',
        targetId: provider.id,
        request: req,
        beforeState,
        afterState: { status: ProviderStatus.APPROVED },
        metadata: {
          notificationType: 'provider_approved',
        },
      });

      return { success: true };
    } catch (error) {
      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.approve',
        targetType: 'provider',
        targetId: provider.id,
        outcome: 'failure',
        request: req,
        beforeState,
        afterState: null,
        metadata: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  /**
   * Spec 1.0.7 §3.3: the admin toggle for a provider's auto-accept setting. Writes an audit
   * entry like the other admin provider actions and returns the updated detail.
   */
  @Patch(':id/auto-accept')
  async setAutoAccept(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: User,
    @Req() req: AuthRequest,
    @Body() body: ProviderAutoAcceptDto,
  ) {
    const provider = await this.providerRepo.findOne({
      where: { id },
      select: ['id', 'autoAcceptBookings'],
    });
    if (!provider) throw new NotFoundException('Provider not found');

    const beforeState = { autoAcceptBookings: provider.autoAcceptBookings ?? false };

    try {
      const res = await this.providerRepo.update(id, { autoAcceptBookings: body.enabled });
      if (!res.affected) throw new NotFoundException('Provider not found');

      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.auto_accept',
        targetType: 'provider',
        targetId: provider.id,
        request: req,
        beforeState,
        afterState: { autoAcceptBookings: body.enabled },
      });

      return this.findOne(id);
    } catch (error) {
      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.auto_accept',
        targetType: 'provider',
        targetId: provider.id,
        outcome: 'failure',
        request: req,
        beforeState,
        afterState: null,
        metadata: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  @Patch(':id/identity-verification')
  async verifyIdentity(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: User,
    @Req() req: AuthRequest,
    @Body() body: ProviderIdentityVerificationDto,
  ) {
    const provider = await this.providerRepo.findOne({
      where: { id },
      select: ['id', 'identityVerifiedAt', 'identityVerificationMethod'],
    });
    if (!provider) throw new NotFoundException('Provider not found');

    const beforeState = {
      identityVerifiedAt: provider.identityVerifiedAt ?? null,
      identityVerificationMethod: provider.identityVerificationMethod ?? null,
    };

    try {
      const res = await this.providerRepo.update(id, {
        identityVerifiedAt: new Date(),
        identityVerificationMethod: body.method,
      });
      if (!res.affected) throw new NotFoundException('Provider not found');

      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.identity_verified',
        targetType: 'provider',
        targetId: provider.id,
        request: req,
        beforeState,
        afterState: { verified: true },
        metadata: {
          method: body.method,
        },
      });

      return { success: true };
    } catch (error) {
      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.identity_verified',
        targetType: 'provider',
        targetId: provider.id,
        outcome: 'failure',
        request: req,
        beforeState,
        afterState: null,
        metadata: {
          method: body.method,
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  @Delete(':id/identity-verification')
  async revokeIdentityVerification(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: User,
    @Req() req: AuthRequest,
  ) {
    const provider = await this.providerRepo.findOne({
      where: { id },
      select: ['id', 'identityVerifiedAt', 'identityVerificationMethod'],
    });
    if (!provider) throw new NotFoundException('Provider not found');

    const beforeState = {
      identityVerifiedAt: provider.identityVerifiedAt ?? null,
      identityVerificationMethod: provider.identityVerificationMethod ?? null,
    };

    try {
      const res = await this.providerRepo.update(id, {
        identityVerifiedAt: null,
        identityVerificationMethod: null,
      });
      if (!res.affected) throw new NotFoundException('Provider not found');

      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.identity_revoked',
        targetType: 'provider',
        targetId: provider.id,
        request: req,
        beforeState,
        afterState: { verified: false },
      });

      return { success: true };
    } catch (error) {
      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.identity_revoked',
        targetType: 'provider',
        targetId: provider.id,
        outcome: 'failure',
        request: req,
        beforeState,
        afterState: null,
        metadata: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  @Patch(':id/reject')
  async reject(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: User,
    @Req() req: AuthRequest,
    @Body() body: ProviderStatusReasonDto,
  ) {
    const provider = await this.providerRepo.findOne({
      where: { id },
      select: ['id', 'status'],
    });
    if (!provider) throw new NotFoundException('Provider not found');

    const beforeState = { status: provider.status };

    try {
      const res = await this.providerRepo.update(id, { status: ProviderStatus.REJECTED });
      if (!res.affected) throw new NotFoundException('Provider not found');

      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.reject',
        targetType: 'provider',
        targetId: provider.id,
        request: req,
        reason: body.reason ?? null,
        beforeState,
        afterState: { status: ProviderStatus.REJECTED },
      });

      return { success: true };
    } catch (error) {
      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.reject',
        targetType: 'provider',
        targetId: provider.id,
        outcome: 'failure',
        request: req,
        reason: body.reason ?? null,
        beforeState,
        afterState: null,
        metadata: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  @Patch(':id/suspend')
  async suspend(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: User,
    @Req() req: AuthRequest,
    @Body() body: ProviderStatusReasonDto,
  ) {
    const provider = await this.providerRepo.findOne({
      where: { id },
      select: ['id', 'status'],
    });
    if (!provider) throw new NotFoundException('Provider not found');

    const beforeState = { status: provider.status };

    try {
      const res = await this.providerRepo.update(id, { status: ProviderStatus.SUSPENDED });
      if (!res.affected) throw new NotFoundException('Provider not found');

      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.suspend',
        targetType: 'provider',
        targetId: provider.id,
        request: req,
        reason: body.reason ?? null,
        beforeState,
        afterState: { status: ProviderStatus.SUSPENDED },
      });

      return { success: true };
    } catch (error) {
      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.suspend',
        targetType: 'provider',
        targetId: provider.id,
        outcome: 'failure',
        request: req,
        reason: body.reason ?? null,
        beforeState,
        afterState: null,
        metadata: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  @Patch(':id/status')
  async changeStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: User,
    @Req() req: AuthRequest,
    @Body() body: ProviderStatusReasonDto & { status: ProviderStatus },
  ) {
    if (!body.status || !Object.values(ProviderStatus).includes(body.status)) {
      throw new BadRequestException('Invalid status');
    }

    const provider = await this.providerRepo.findOne({
      where: { id },
      select: ['id', 'userId', 'status'],
    });
    if (!provider) throw new NotFoundException('Provider not found');

    const newStatus = body.status;
    if (newStatus === ProviderStatus.APPROVED) {
      await this.assertUserEmailVerified(provider.userId);
    }

    const beforeState = { status: provider.status };

    try {
      const res = await this.providerRepo.update(id, { status: newStatus });
      if (!res.affected) throw new NotFoundException('Provider not found');

      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.status_change',
        targetType: 'provider',
        targetId: provider.id,
        request: req,
        reason: body.reason ?? null,
        beforeState,
        afterState: { status: newStatus },
      });

      return { success: true };
    } catch (error) {
      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.status_change',
        targetType: 'provider',
        targetId: provider.id,
        outcome: 'failure',
        request: req,
        reason: body.reason ?? null,
        beforeState,
        afterState: null,
        metadata: {
          desiredStatus: newStatus,
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  @Delete(':id')
  async deleteProvider(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: User,
    @Req() req: AuthRequest,
  ) {
    const provider = await this.providerRepo.findOne({
      where: { id },
      withDeleted: true,
      select: ['id', 'status', 'businessName', 'createdAt'],
    });
    if (!provider) throw new NotFoundException('Provider not found');

    const beforeState = {
      id: provider.id,
      status: provider.status,
      businessName: provider.businessName,
      deleted: !!provider.deletedAt,
    };

    try {
      await this.providerRepo.softDelete(id);

      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.delete',
        targetType: 'provider',
        targetId: provider.id,
        request: req,
        beforeState,
        afterState: { deleted: true },
      });

      return { success: true };
    } catch (error) {
      await this.auditService.record({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: 'admin.provider.delete',
        targetType: 'provider',
        targetId: provider.id,
        outcome: 'failure',
        request: req,
        beforeState,
        afterState: null,
        metadata: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  private parseStatus(status?: string): ProviderStatus | undefined {
    if (!status) return undefined;
    const allowed = Object.values(ProviderStatus);
    if (!allowed.includes(status as ProviderStatus)) {
      throw new BadRequestException('Invalid status');
    }
    return status as ProviderStatus;
  }
}
