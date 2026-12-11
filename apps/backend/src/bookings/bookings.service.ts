import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Raw, Repository } from 'typeorm';
import { Booking, BookingStatus, CancelledBy } from '../entities/booking.entity';
import { BookingDailyCounter } from '../entities/booking-daily-counter.entity';
import { Service } from '../entities/service.entity';
import { Provider } from '../entities/provider.entity';
import { AvailabilitySchedule } from '../entities/availability-schedule.entity';
import { TimeBlock } from '../entities/time-block.entity';
import { UserRole } from '../entities/user.entity';
import { Address } from '../entities/address.entity';
import { CreateBookingDto } from './dto/create-booking.dto';
import { RescheduleBookingDto } from './dto/reschedule-booking.dto';
import { CancelBookingDto } from './dto/cancel-booking.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { AccessService } from '../authorization/access.service';
import { berlinWallClockToUtcMs, getBerlinToday } from '../common/utils/berlin-time.util';
import { StaffService } from '../providers/staff.service';
import { providerDayLockKey } from '../providers/staff-constants';
import { toBookingResponse } from './booking-response.mapper';

type NotificationPayload = Parameters<NotificationsService['sendToUser']>[0];

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(Service)
    private readonly serviceRepo: Repository<Service>,
    @InjectRepository(Provider)
    private readonly providerRepo: Repository<Provider>,
    @InjectRepository(AvailabilitySchedule)
    private readonly availabilityScheduleRepo: Repository<AvailabilitySchedule>,
    @InjectRepository(TimeBlock)
    private readonly timeBlockRepo: Repository<TimeBlock>,
    @InjectRepository(Address)
    private readonly addressRepo: Repository<Address>,
    private readonly notificationsService: NotificationsService,
    private readonly access: AccessService,
    private readonly staffService: StaffService,
    @InjectDataSource() private readonly dataSource?: DataSource,
  ) {}

  private async sendNotificationSafely(
    context: string,
    payload: NotificationPayload,
  ): Promise<void> {
    try {
      await this.notificationsService.sendToUser(payload);
    } catch (error) {
      this.logger.warn(
        `Notification failed during ${context} for user ${payload.userId}: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
      throw error;
    }
  }

  private async fireNotificationsAndUpdateFlags(
    bookingId: string,
    notificationTasks: Array<{ context: string; payload: NotificationPayload }>,
  ): Promise<void> {
    try {
      if (notificationTasks.length === 0) return;

      let notificationsPending = false;
      let notificationsError: string | null = null;
      const errors: string[] = [];

      for (const task of notificationTasks) {
        try {
          await this.sendNotificationSafely(task.context, task.payload);
        } catch (error) {
          notificationsPending = true;
          const errStr =
            error instanceof Error
              ? `${error.message}${error.stack ? '\n' + error.stack.slice(0, 1500) : ''}`
              : String(error);
          errors.push(`[${task.context}] ${errStr.slice(0, 400)}`);
        }
      }

      if (errors.length > 0) {
        notificationsError = errors.join('; ').slice(0, 2000);
      }

      try {
        await this.bookingRepo
          .createQueryBuilder()
          .update(Booking)
          .set({ notificationsPending, notificationsError })
          .where('id = :id', { id: bookingId })
          .execute();
      } catch (updateErr) {
        this.logger.error(
          `Failed to update notification flags for booking ${bookingId}: ${
            updateErr instanceof Error ? updateErr.message : String(updateErr)
          }`,
        );
      }
    } catch (outerErr) {
      this.logger.error(
        `Unexpected error firing notifications for booking ${bookingId}: ${
          outerErr instanceof Error ? outerErr.message : String(outerErr)
        }`,
      );
    }
  }

  private async generateBookingNumber(
    scheduledDate: string,
    manager: EntityManager,
  ): Promise<string> {
    const compactDate = scheduledDate.replace(/-/g, '');
    const counterDate = scheduledDate;

    if (!manager) {
      const fallbackSuffix = Math.floor(1000 + Math.random() * 9000).toString();
      return `HC-${compactDate}-${fallbackSuffix}`;
    }

    const repo = manager.getRepository(BookingDailyCounter);

    const row = await repo
      .createQueryBuilder('c')
      .where('c.date = :date', { date: counterDate })
      .setLock('pessimistic_write')
      .getOne();

    let counter: number;
    if (!row) {
      counter = 1;
      await repo.insert({ date: counterDate, counter: 1 });
    } else {
      counter = row.counter + 1;
      await repo.update({ id: row.id }, { counter });
    }

    const suffix = counter.toString().padStart(4, '0');
    return `HC-${compactDate}-${suffix}`;
  }

  private timeToMinutes(time: string): number {
    const [hours, minutes] = time.split(':').map(Number);
    return hours * 60 + minutes;
  }

  private intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
    return aStart < bEnd && bStart < aEnd;
  }

  private sumServiceDurationMin(services: Array<{ durationMin?: number | string | null }>): number {
    const total = services.reduce<number>((sum, s) => {
      const n = Number(s?.durationMin ?? 0);
      return sum + (Number.isFinite(n) ? n : 0);
    }, 0);
    return Math.max(total, 30);
  }

  private async acquireProviderDayXactLock(
    manager: EntityManager,
    providerId: string,
    scheduledDate: string,
  ): Promise<void> {
    // HAI-13 Fix 2: the key comes from the one shared builder (`providerDayLockKey`), also
    // used by `createAbsence`, so both paths provably take the same advisory lock.
    const lockKey = providerDayLockKey(providerId, scheduledDate);
    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtext($1::text))',
      [lockKey],
    );
  }

  private async validateBookingSlot(
    providerId: string,
    scheduledDate: string,
    scheduledTime: string,
    serviceDurationMin: number,
    bufferMin: number,
  ): Promise<void> {
    const scheduledUtcMs = berlinWallClockToUtcMs(scheduledDate, scheduledTime);
    if (scheduledUtcMs < Date.now()) {
      throw new BadRequestException('Buchungen in der Vergangenheit sind nicht möglich.');
    }

    const provider = await this.providerRepo.findOne({
      where: { id: providerId },
      select: ['id', 'isOnline', 'status', 'bufferMinutes'],
    });

    if (!provider) {
      throw new NotFoundException('Anbieter nicht gefunden.');
    }

    if (!provider.isOnline) {
      throw new BadRequestException(
        'Der Anbieter nimmt derzeit keine Buchungen an.',
      );
    }

    if (provider.status?.toLowerCase() !== 'approved') {
      throw new BadRequestException(
        'Dieser Anbieter ist nicht freigeschaltet.',
      );
    }

    const effectiveBuffer = bufferMin >= 0 ? bufferMin : (provider.bufferMinutes ?? 0);

    const dateObj = new Date(`${scheduledDate}T${scheduledTime}:00`);
    const dayOfWeek = dateObj.getDay();

    const schedule = await this.availabilityScheduleRepo.findOne({
      where: {
        providerId,
        dayOfWeek,
      },
    });

    if (!schedule || !schedule.isOpen) {
      throw new BadRequestException(
        'Der Anbieter ist an diesem Wochentag nicht verfuegbar.',
      );
    }

    if (!schedule.openTime || !schedule.closeTime) {
      throw new BadRequestException(
        'Für diesen Tag sind keine gueltigen Oeffnungszeiten hinterlegt.',
      );
    }

    const startMinutes = this.timeToMinutes(scheduledTime);
    const endMinutes = startMinutes + serviceDurationMin + effectiveBuffer;
    const openMinutes = this.timeToMinutes(schedule.openTime);
    const closeMinutes = this.timeToMinutes(schedule.closeTime);

    if (startMinutes < openMinutes || startMinutes >= closeMinutes) {
      throw new BadRequestException(
        `Der Anbieter ist nur zwischen ${schedule.openTime.slice(0, 5)} und ${schedule.closeTime.slice(0, 5)} Uhr verfügbar.`,
      );
    }
    if (endMinutes > closeMinutes) {
      const hours = Math.floor((closeMinutes - startMinutes - effectiveBuffer) / 60);
      const mins = (closeMinutes - startMinutes - effectiveBuffer) % 60;
      const maxStr = `${hours * 60 + mins} Min`;
      throw new BadRequestException(
        `Die gewählte Dienstleistung überschreitet die Öffnungszeiten. Maximal verfügbare Dauer ab ${scheduledTime}: ${maxStr}.`,
      );
    }

    // Only provider-wide blocks count here (`staffId IS NULL`). A team member's
    // absence (spec 1.0.7 §1.4) is stored with `staffId` set and must not block the
    // whole salon — the per-staff availability engine is a later package.
    const activeBlocks = await this.timeBlockRepo.find({
      where: { providerId, staffId: IsNull() },
    });

    for (const block of activeBlocks) {
      if (scheduledDate >= block.startDate && scheduledDate <= block.endDate) {
        if (block.isAllDay) {
          throw new ConflictException(
            'Der Anbieter ist an diesem Tag nicht verfügbar (blockiert).',
          );
        }

        if (block.startTime && block.endTime) {
          const blockStartMin = this.timeToMinutes(block.startTime);
          const blockEndMin = this.timeToMinutes(block.endTime);

          if (this.intervalsOverlap(startMinutes, endMinutes, blockStartMin, blockEndMin)) {
            throw new ConflictException(
              'Der Anbieter ist zu dieser Uhrzeit nicht verfügbar (blockiert).',
            );
          }
        }
      }
    }
  }

  private async assertNoBookingConflict(
    repo: Repository<Booking>,
    providerId: string,
    scheduledDate: string,
    newStartMinutes: number,
    newEndMinutes: number,
    bufferMinutes: number,
    excludeBookingId?: string,
  ): Promise<void> {
    const sameDayBookings = repo
      .createQueryBuilder('booking')
      .leftJoinAndSelect('booking.services', 'service')
      .select(['booking.id', 'booking.scheduledTime', 'service.durationMin'])
      .where('booking.providerId = :providerId', { providerId })
      .andWhere('booking.scheduledDate = :scheduledDate', { scheduledDate })
      .andWhere('booking.status NOT IN (:...inactiveStatuses)', {
        inactiveStatuses: [BookingStatus.CANCELLED],
      });

    if (excludeBookingId) {
      sameDayBookings.andWhere('booking.id != :excludeBookingId', {
        excludeBookingId,
      });
    }

    const bookings = await sameDayBookings.getMany();
    for (const booking of bookings) {
      if (!booking.scheduledTime) continue;
      const existingStart = this.timeToMinutes(booking.scheduledTime);
      const existingDuration = this.sumServiceDurationMin(booking.services ?? []);
      const existingEnd = existingStart + existingDuration + bufferMinutes;
      if (this.intervalsOverlap(newStartMinutes, newEndMinutes, existingStart, existingEnd)) {
        throw new ConflictException(
          'Dieser Zeitslot überschneidet sich mit einer bestehenden Buchung. Bitte wähle eine andere Zeit.',
        );
      }
    }
  }

  private async findIdempotentPendingBooking(
    repo: Repository<Booking>,
    clientId: string,
    providerId: string,
    scheduledDate: string,
    scheduledTime: string,
    serviceIds: string[],
    teamMode: boolean,
    requestedStaffId: string | null,
  ): Promise<Booking | null> {
    const qb = repo
      .createQueryBuilder('booking')
      .leftJoinAndSelect('booking.services', 'service')
      .where('booking.clientId = :clientId', { clientId })
      .andWhere('booking.providerId = :providerId', { providerId })
      .andWhere('booking.scheduledDate = :scheduledDate', { scheduledDate })
      .andWhere('booking.scheduledTime = :scheduledTime', { scheduledTime })
      .andWhere('booking.status = :status', { status: BookingStatus.PENDING });

    // Fix HAI-12 #8: in team mode the replay must also match the requested person
    // (NULL = "Keine Präferenz"). Classic providers keep the previous behaviour.
    if (teamMode) {
      qb.andWhere('booking.requestedStaffId IS NOT DISTINCT FROM :requestedStaffId', {
        requestedStaffId,
      });
    }

    const existing = await qb.getOne();

    if (!existing) return null;

    const existingIds = existing.services.map((s) => s.id).sort();
    const requestedIds = [...serviceIds].sort();
    if (existingIds.length !== requestedIds.length) return null;
    for (let i = 0; i < existingIds.length; i++) {
      if (existingIds[i] !== requestedIds[i]) return null;
    }

    return existing;
  }

  /**
   * Fix HAI-12 #4: a Postgres unique violation on either active-slot index (the engine
   * considered the slot free but the DB disagreed) must surface as a 409, never a 500.
   */
  private isSlotUniqueViolation(err: unknown): boolean {
    const e = err as
      | { code?: string; constraint?: string; detail?: string; message?: string }
      | null
      | undefined;
    if (!e || e.code !== '23505') return false;
    const hay = `${e.constraint ?? ''} ${e.detail ?? ''} ${e.message ?? ''}`;
    return (
      hay.includes('uq_active_bookings_slot') || hay.includes('uq_active_bookings_staff_slot')
    );
  }

  /**
   * Builds the 409 for a DB-rejected slot. In team mode the body carries `alternatives`
   * (computed on fresh connections, outside the aborted create transaction); classic
   * providers get `SLOT_TAKEN` only.
   */
  private async slotConflictError(
    providerId: string,
    scheduledDate: string,
    scheduledTime: string,
    serviceIds: string[],
    requestedStaffId: string | null,
  ): Promise<ConflictException> {
    let alternatives: Array<{ date: string; time: string }> | null = null;
    try {
      alternatives = await this.staffService.alternativesForTakenSlot(
        providerId,
        scheduledDate,
        serviceIds,
        requestedStaffId ?? undefined,
        this.timeToMinutes(scheduledTime),
      );
    } catch {
      alternatives = null;
    }

    const message =
      'Dieser Zeitslot überschneidet sich mit einer bestehenden Buchung. Bitte wähle eine andere Zeit.';
    return new ConflictException(
      alternatives
        ? { message, errorCode: 'SLOT_TAKEN', alternatives }
        : { message, errorCode: 'SLOT_TAKEN' },
    );
  }

  private async loadFullBooking(id: string): Promise<Booking | null> {
    return this.bookingRepo.findOne({
      where: { id },
      relations: ['services', 'provider', 'provider.user', 'client'],
    });
  }

  async createBooking(clientId: string, dto: CreateBookingDto) {
    const actor = { id: clientId, role: UserRole.CLIENT };
    await this.access.authorizeBooking(actor, 'booking:create', undefined, {
      clientId: actor.id,
      providerId: dto.providerId,
    });

    const { providerId, serviceIds, scheduledDate, scheduledTime, isMobile, clientNotes, staffId: requestedStaffId } = dto;
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    const timeRegex = /^\d{2}:\d{2}$/;

    if (!dateRegex.test(scheduledDate)) {
      throw new BadRequestException('scheduledDate must be in YYYY-MM-DD format');
    }

    if (!timeRegex.test(scheduledTime)) {
      throw new BadRequestException('scheduledTime must be in HH:MM format');
    }

    const services = await this.serviceRepo.findBy({ id: In(serviceIds) });
    if (services.length !== serviceIds.length) {
      throw new BadRequestException('One or more services could not be resolved');
    }

    const providerData = await this.providerRepo.findOne({
      where: { id: providerId },
      select: ['id', 'bufferMinutes', 'identityVerifiedAt', 'providerType'],
    });
    if (!providerData) {
      throw new NotFoundException('Anbieter nicht gefunden.');
    }

    if (isMobile && providerData.identityVerifiedAt == null) {
      throw new BadRequestException(
        'Hausbesuche sind nur bei Anbieterinnen mit geprüfter Identität möglich.',
      );
    }

    const bufferMin = providerData.bufferMinutes ?? 0;

    // Fix HAI-12 #8: team mode decides whether the replay must also match the requested
    // person. Normalised to lower case (NULL = "Keine Präferenz").
    const teamMode = await this.staffService.isTeamModeProvider(providerData);
    const normalizedRequestedStaffId = requestedStaffId
      ? requestedStaffId.toLowerCase()
      : null;
    const serviceDurationMin = this.sumServiceDurationMin(services);
    const newStartMinutes = this.timeToMinutes(scheduledTime);
    const newEndMinutes = newStartMinutes + serviceDurationMin + bufferMin;

    const allDayBlockExists = await this.timeBlockRepo
      .createQueryBuilder('block')
      .where('block.providerId = :providerId', { providerId })
      .andWhere('block.startDate <= :date', { date: scheduledDate })
      .andWhere('block.endDate >= :date', { date: scheduledDate })
      .andWhere('block.isAllDay = true')
      .andWhere('block.staffId IS NULL')
      .getOne();

    if (allDayBlockExists) {
      throw new ConflictException(
        'Dieser Tag ist vom Anbieter blockiert und steht nicht zur Verfügung.',
      );
    }

    await this.validateBookingSlot(providerId, scheduledDate, scheduledTime, serviceDurationMin, bufferMin);

    const totalPrice = services.reduce((sum, service) => sum + Number(service.price), 0);

    let addressSnapshot: {
      addressStreet: string;
      addressHouseNumber: string;
      addressCity: string;
      addressPostalCode: string;
    } | null = null;

    if (isMobile) {
      if (!dto.addressId) {
        throw new BadRequestException('addressId ist erforderlich für mobile Buchungen.');
      }
      const address = await this.addressRepo.findOne({
        where: { id: dto.addressId, userId: clientId },
      });
      if (!address) {
        throw new NotFoundException('Adresse nicht gefunden.');
      }
      addressSnapshot = {
        addressStreet: address.street,
        addressHouseNumber: address.houseNumber,
        addressCity: address.city,
        addressPostalCode: address.postalCode,
      };
    }

    const useTransaction = !!this.dataSource;
    let savedBookingId: string;
    let notificationTasks: Array<{ context: string; payload: NotificationPayload }> = [];

    if (useTransaction && this.dataSource) {
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        const manager = queryRunner.manager;

        await manager.query('SET LOCAL statement_timeout = \'10s\'');

        await this.acquireProviderDayXactLock(manager, providerId, scheduledDate);

        const idempotentBooking = await this.findIdempotentPendingBooking(
          manager.getRepository(Booking),
          clientId,
          providerId,
          scheduledDate,
          scheduledTime,
          serviceIds,
          teamMode,
          normalizedRequestedStaffId,
        );
        if (idempotentBooking) {
          await queryRunner.commitTransaction();
          const full = await this.loadFullBooking(idempotentBooking.id);
          return {
            message: 'Booking created successfully',
            booking: toBookingResponse((full ?? idempotentBooking) as Booking, actor),
          };
        }

        // Spec 1.0.7 §3.3 — one shared engine decides the team member. Classic
        // providers get `teamMode:false` and keep the provider-wide conflict check.
        const staffResolution = await this.staffService.resolveStaffForBooking(
          manager,
          providerId,
          scheduledDate,
          scheduledTime,
          serviceIds,
          serviceDurationMin,
          bufferMin,
          normalizedRequestedStaffId,
        );

        if (!staffResolution.teamMode) {
          await this.assertNoBookingConflict(
            manager.getRepository(Booking),
            providerId,
            scheduledDate,
            newStartMinutes,
            newEndMinutes,
            bufferMin,
          );
        }

        const bookingNumber = await this.generateBookingNumber(scheduledDate, manager);

        const booking = manager.getRepository(Booking).create({
          bookingNumber,
          clientId,
          providerId,
          status: BookingStatus.PENDING,
          scheduledDate,
          scheduledTime,
          isMobile,
          clientNotes: clientNotes || '',
          services,
          totalPrice,
          paymentMethod: 'CASH',
          notificationsPending: false,
          notificationsError: null,
          staffId: staffResolution.staffId,
          requestedStaffId: staffResolution.requestedStaffId,
          ...(addressSnapshot || {}),
        });

        const saved = await manager.getRepository(Booking).save(booking);
        savedBookingId = saved.id;

        await queryRunner.commitTransaction();
      } catch (err) {
        await queryRunner.rollbackTransaction();
        if (this.isSlotUniqueViolation(err)) {
          throw await this.slotConflictError(
            providerId,
            scheduledDate,
            scheduledTime,
            serviceIds,
            normalizedRequestedStaffId,
          );
        }
        throw err;
      } finally {
        await queryRunner.release();
      }
    } else {
      const nonTxDs = this.bookingRepo.manager.connection;
      const nonTxQr = nonTxDs.createQueryRunner();
      await nonTxQr.connect();
      await nonTxQr.startTransaction();
      try {
        const nonTxManager = nonTxQr.manager;

        await nonTxManager.query('SET LOCAL statement_timeout = \'10s\'');

        await this.acquireProviderDayXactLock(nonTxManager, providerId, scheduledDate);

        const idempotentBooking = await this.findIdempotentPendingBooking(
          nonTxManager.getRepository(Booking),
          clientId,
          providerId,
          scheduledDate,
          scheduledTime,
          serviceIds,
          teamMode,
          normalizedRequestedStaffId,
        );
        if (idempotentBooking) {
          await nonTxQr.commitTransaction();
          const full = await this.loadFullBooking(idempotentBooking.id);
          return {
            message: 'Booking created successfully',
            booking: toBookingResponse((full ?? idempotentBooking) as Booking, actor),
          };
        }

        // Same shared engine as the transactional path (spec 1.0.7 §3.3).
        const staffResolution = await this.staffService.resolveStaffForBooking(
          nonTxManager,
          providerId,
          scheduledDate,
          scheduledTime,
          serviceIds,
          serviceDurationMin,
          bufferMin,
          normalizedRequestedStaffId,
        );

        if (!staffResolution.teamMode) {
          await this.assertNoBookingConflict(
            nonTxManager.getRepository(Booking),
            providerId,
            scheduledDate,
            newStartMinutes,
            newEndMinutes,
            bufferMin,
          );
        }

        const bookingNumber = await this.generateBookingNumber(scheduledDate, nonTxManager);

        const booking = nonTxManager.getRepository(Booking).create({
          bookingNumber,
          clientId,
          providerId,
          status: BookingStatus.PENDING,
          scheduledDate,
          scheduledTime,
          isMobile,
          clientNotes: clientNotes || '',
          services,
          totalPrice,
          paymentMethod: 'CASH',
          notificationsPending: false,
          notificationsError: null,
          staffId: staffResolution.staffId,
          requestedStaffId: staffResolution.requestedStaffId,
          ...(addressSnapshot || {}),
        });

        const saved = await nonTxManager.getRepository(Booking).save(booking);
        savedBookingId = saved.id;
        await nonTxQr.commitTransaction();
      } catch (err) {
        await nonTxQr.rollbackTransaction();
        if (this.isSlotUniqueViolation(err)) {
          throw await this.slotConflictError(
            providerId,
            scheduledDate,
            scheduledTime,
            serviceIds,
            normalizedRequestedStaffId,
          );
        }
        throw err;
      } finally {
        await nonTxQr.release();
      }
    }

    const fullBooking = await this.loadFullBooking(savedBookingId);

    if (fullBooking?.provider?.userId && fullBooking?.client) {
      notificationTasks.push({
        context: 'booking creation',
        payload: {
          userId: fullBooking.provider.userId,
          type: 'new_booking',
          titleDe: 'Neue Buchungsanfrage',
          titleEn: 'New Booking Request',
          bodyDe: `${fullBooking.client.firstName} möchte einen Termin am ${fullBooking.scheduledDate} um ${fullBooking.scheduledTime} Uhr`,
          bodyEn: `${fullBooking.client.firstName} wants to book on ${fullBooking.scheduledDate} at ${fullBooking.scheduledTime}`,
          data: { screen: `/(provider)/booking-request/${fullBooking.id}`, bookingId: fullBooking.id },
        },
      });
    }

    if (notificationTasks.length > 0) {
      try {
        await this.fireNotificationsAndUpdateFlags(savedBookingId, notificationTasks);
      } catch (err) {
        this.logger.error(
          `Notification dispatch failed for booking ${savedBookingId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return {
      message: 'Booking created successfully',
      booking: toBookingResponse(fullBooking!, actor),
    };
  }

  async findOne(id: string, user: any) {
    const actor = this.access.ensureAuthenticatedActor(user);
    await this.access.authorizeBooking(actor, 'booking:read', id);

    const booking = await this.bookingRepo.findOne({
      where: { id },
      relations: ['provider', 'provider.user', 'services', 'client'],
    });

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    return toBookingResponse(booking, actor);
  }

  async findAll(user: any, statusStr: string, page: number, limit: number, todayOnly = false, month?: string) {
    const actor = this.access.ensureAuthenticatedActor(user);
    const userId = actor.id;
    const role = actor.role;

    const where: any = {};
    if (role === UserRole.CLIENT) {
      where.clientId = userId;
    } else if (role === UserRole.PROVIDER) {
      const provider = await this.providerRepo.findOne({ where: { userId } });
      if (provider) {
        where.providerId = provider.id;
      } else {
        return { data: [], total: 0, page, limit };
      }
    }

    if (todayOnly) {
      where.scheduledDate = getBerlinToday();
    } else if (month) {
      if (!/^\d{4}-\d{2}$/.test(month)) {
        throw new BadRequestException('Monat muss im JJJJ-MM-Format sein, z.B. 2026-09.');
      }
      const [yearStr, monthNumStr] = month.split('-');
      const year = parseInt(yearStr, 10);
      const monthNum = parseInt(monthNumStr, 10);
      if (monthNum < 1 || monthNum > 12 || Number.isNaN(year) || Number.isNaN(monthNum)) {
        throw new BadRequestException('Monat muss im JJJJ-MM-Format sein, z.B. 2026-09.');
      }
      const startDate = `${month}-01`;
      const nextMonthNum = monthNum === 12 ? 1 : monthNum + 1;
      const nextYear = monthNum === 12 ? year + 1 : year;
      const endDate = `${nextYear}-${String(nextMonthNum).padStart(2, '0')}-01`;
      where.scheduledDate = Raw(
        (alias) => `${alias} >= :startDate AND ${alias} < :endDate`,
        { startDate, endDate },
      );
    } else if (statusStr) {
      const rawStatuses = statusStr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const allowed = new Set<string>(Object.values(BookingStatus));
      const normalized = rawStatuses
        .map((s) => s.toUpperCase())
        .filter((s) => allowed.has(s));

      if (normalized.length === 0) {
        throw new BadRequestException('Invalid booking status filter');
      }

      where.status = In(normalized as BookingStatus[]);
    }

    const [data, total] = await this.bookingRepo.findAndCount({
      where,
      relations: ['provider', 'provider.user', 'services', 'client'],
      order: {
        scheduledDate: 'DESC',
        scheduledTime: 'DESC',
      },
      skip: (page - 1) * limit,
      take: limit,
    });

    return {
      data: data.map((b) => toBookingResponse(b, actor)),
      total,
      page,
      limit,
    };
  }

  async rescheduleBooking(id: string, user: any, dto: RescheduleBookingDto) {
    const actor = this.access.ensureAuthenticatedActor(user);
    await this.access.authorizeBooking(actor, 'booking:update', id);

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    const timeRegex = /^\d{2}:\d{2}$/;

    if (!dateRegex.test(dto.scheduledDate)) {
      throw new BadRequestException('scheduledDate must be in YYYY-MM-DD format');
    }

    if (!timeRegex.test(dto.scheduledTime)) {
      throw new BadRequestException('scheduledTime must be in HH:MM format');
    }

    const initialBooking = await this.bookingRepo.findOne({
      where: { id },
      relations: ['provider', 'provider.user', 'client', 'services'],
    });

    if (!initialBooking) {
      throw new NotFoundException('Buchung nicht gefunden.');
    }

    const allowedStatuses: BookingStatus[] = [BookingStatus.PENDING, BookingStatus.CONFIRMED];
    if (!allowedStatuses.includes(initialBooking.status)) {
      throw new BadRequestException(
        'Dieser Termin kann nicht verschoben werden.'
      );
    }

    const bufferMin = initialBooking.provider?.bufferMinutes ?? 0;
    const serviceDurationMin = this.sumServiceDurationMin(initialBooking.services ?? []);
    const newStartMinutes = this.timeToMinutes(dto.scheduledTime);
    const newEndMinutes = newStartMinutes + serviceDurationMin + bufferMin;

    await this.validateBookingSlot(
      initialBooking.providerId,
      dto.scheduledDate,
      dto.scheduledTime,
      serviceDurationMin,
      bufferMin,
    );

    const useTransaction = !!this.dataSource;
    let notificationTasks: Array<{ context: string; payload: NotificationPayload }> = [];

    if (useTransaction && this.dataSource) {
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        const manager = queryRunner.manager;
        const repo = manager.getRepository(Booking);

        await this.acquireProviderDayXactLock(
          manager,
          initialBooking.providerId,
          dto.scheduledDate,
        );

        await this.assertNoBookingConflict(
          repo,
          initialBooking.providerId,
          dto.scheduledDate,
          newStartMinutes,
          newEndMinutes,
          bufferMin,
          id,
        );

        const booking = await repo.findOne({ where: { id } });
        if (!booking) throw new NotFoundException('Buchung nicht gefunden.');

        booking.scheduledDate = dto.scheduledDate;
        booking.scheduledTime = dto.scheduledTime;
        booking.status = BookingStatus.PENDING;

        if (dto.reason) {
          booking.clientNotes = booking.clientNotes
            ? `${booking.clientNotes}\n\n[Reschedule Reason]: ${dto.reason}`
            : `[Reschedule Reason]: ${dto.reason}`;
        }

        await repo.save(booking);
        await queryRunner.commitTransaction();
      } catch (err) {
        await queryRunner.rollbackTransaction();
        throw err;
      } finally {
        await queryRunner.release();
      }
    } else {
      const nonTxLockDs = this.bookingRepo.manager.connection;
      const nonTxQr = nonTxLockDs.createQueryRunner();
      await nonTxQr.connect();
      await nonTxQr.startTransaction();
      try {
        const nonTxManager = nonTxQr.manager;
        const nonTxRepo = nonTxManager.getRepository(Booking);

        await this.acquireProviderDayXactLock(
          nonTxManager,
          initialBooking.providerId,
          dto.scheduledDate,
        );

        await this.assertNoBookingConflict(
          nonTxRepo,
          initialBooking.providerId,
          dto.scheduledDate,
          newStartMinutes,
          newEndMinutes,
          bufferMin,
          id,
        );

        const booking = await nonTxRepo.findOne({ where: { id } });
        if (!booking) throw new NotFoundException('Buchung nicht gefunden.');

        booking.scheduledDate = dto.scheduledDate;
        booking.scheduledTime = dto.scheduledTime;
        booking.status = BookingStatus.PENDING;

        if (dto.reason) {
          booking.clientNotes = booking.clientNotes
            ? `${booking.clientNotes}\n\n[Reschedule Reason]: ${dto.reason}`
            : `[Reschedule Reason]: ${dto.reason}`;
        }

        await nonTxRepo.save(booking);
        await nonTxQr.commitTransaction();
      } catch (err) {
        await nonTxQr.rollbackTransaction();
        throw err;
      } finally {
        await nonTxQr.release();
      }
    }

    const bookingAfter = await this.loadFullBooking(id);
    if (bookingAfter?.provider?.userId && bookingAfter?.client) {
      notificationTasks.push({
        context: 'booking reschedule',
        payload: {
          userId: bookingAfter.provider.userId,
          type: 'booking_rescheduled',
          titleDe: 'Terminverschiebung angefragt',
          titleEn: 'Reschedule Requested',
          bodyDe: `${bookingAfter.client.firstName} möchte den Termin auf ${dto.scheduledDate} um ${dto.scheduledTime} Uhr verschieben`,
          bodyEn: `${bookingAfter.client.firstName} wants to reschedule to ${dto.scheduledDate} at ${dto.scheduledTime}`,
          data: { screen: `/(provider)/booking-request/${bookingAfter.id}`, bookingId: bookingAfter.id },
        },
      });
    }

    if (notificationTasks.length > 0 && bookingAfter) {
      try {
        await this.fireNotificationsAndUpdateFlags(bookingAfter.id, notificationTasks);
      } catch (err) {
        this.logger.error(
          `Notification dispatch failed for booking ${bookingAfter.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return this.findOne(id, user);
  }

  async cancelBooking(id: string, user: any, dto: CancelBookingDto) {
    const actor = this.access.ensureAuthenticatedActor(user);
    const loadedBooking = await this.access.authorizeBooking(actor, 'booking:cancel', id) as Booking;

    const initialBooking = await this.bookingRepo.findOne({
      where: { id },
      relations: ['provider', 'provider.user', 'client'],
    });

    if (!initialBooking) {
      throw new NotFoundException('Booking not found');
    }

    let cancelledBy: CancelledBy;

    if (actor.role === UserRole.CLIENT) {
      cancelledBy = CancelledBy.CLIENT;
    } else if (actor.role === UserRole.PROVIDER) {
      cancelledBy = CancelledBy.PROVIDER;
    } else {
      cancelledBy = loadedBooking.cancelledBy ?? CancelledBy.CLIENT;
    }

    if (initialBooking.status !== BookingStatus.PENDING && initialBooking.status !== BookingStatus.CONFIRMED) {
      throw new BadRequestException('Only PENDING or CONFIRMED bookings can be cancelled');
    }

    const useTransaction = !!this.dataSource;
    let notificationTasks: Array<{ context: string; payload: NotificationPayload }> = [];

    if (useTransaction && this.dataSource) {
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        const manager = queryRunner.manager;
        const repo = manager.getRepository(Booking);

        const booking = await repo.findOne({ where: { id } });
        if (!booking) throw new NotFoundException('Booking not found');

        booking.cancelledBy = cancelledBy;
        booking.status = BookingStatus.CANCELLED;
        booking.cancelledAt = new Date();

        const cancelDetails = dto.notes
          ? `[Cancel Reason]: ${dto.reason}\n${dto.notes}`
          : `[Cancel Reason]: ${dto.reason}`;

        booking.clientNotes = booking.clientNotes
          ? `${booking.clientNotes}\n\n${cancelDetails}`
          : cancelDetails;

        await repo.save(booking);
        await queryRunner.commitTransaction();
      } catch (err) {
        await queryRunner.rollbackTransaction();
        throw err;
      } finally {
        await queryRunner.release();
      }
    } else {
      const booking = await this.bookingRepo.findOne({ where: { id } });
      if (!booking) throw new NotFoundException('Booking not found');

      booking.cancelledBy = cancelledBy;
      booking.status = BookingStatus.CANCELLED;
      booking.cancelledAt = new Date();

      const cancelDetails = dto.notes
        ? `[Cancel Reason]: ${dto.reason}\n${dto.notes}`
        : `[Cancel Reason]: ${dto.reason}`;

      booking.clientNotes = booking.clientNotes
        ? `${booking.clientNotes}\n\n${cancelDetails}`
        : cancelDetails;

      await this.bookingRepo.save(booking);
    }

    const bookingAfter = await this.loadFullBooking(id);
    if (bookingAfter) {
      if (cancelledBy === CancelledBy.CLIENT && bookingAfter.provider?.userId && bookingAfter.client) {
        notificationTasks.push({
          context: 'booking cancellation by client',
          payload: {
            userId: bookingAfter.provider.userId,
            type: 'booking_cancelled_by_client',
            titleDe: 'Termin storniert',
            titleEn: 'Appointment Cancelled',
            bodyDe: `${bookingAfter.client.firstName} hat den Termin am ${bookingAfter.scheduledDate} um ${bookingAfter.scheduledTime} Uhr storniert`,
            bodyEn: `${bookingAfter.client.firstName} cancelled the appointment on ${bookingAfter.scheduledDate} at ${bookingAfter.scheduledTime}`,
            data: { screen: '/(provider)/calendar', bookingId: bookingAfter.id },
          },
        });
      }

      if (cancelledBy === CancelledBy.PROVIDER && bookingAfter.provider) {
        notificationTasks.push({
          context: 'booking cancellation by provider',
          payload: {
            userId: bookingAfter.clientId,
            type: 'booking_cancelled_by_provider',
            titleDe: 'Termin abgesagt',
            titleEn: 'Appointment Cancelled',
            bodyDe: `${bookingAfter.provider.businessName} hat deinen Termin am ${bookingAfter.scheduledDate} leider abgesagt`,
            bodyEn: `${bookingAfter.provider.businessName} has cancelled your appointment on ${bookingAfter.scheduledDate}`,
            data: { screen: `/(client)/appointments/${bookingAfter.id}`, bookingId: bookingAfter.id },
          },
        });
      }

      if (notificationTasks.length > 0) {
        try {
          await this.fireNotificationsAndUpdateFlags(bookingAfter.id, notificationTasks);
        } catch (err) {
          this.logger.error(
            `Notification dispatch failed for booking ${bookingAfter.id}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }

    return this.findOne(id, user);
  }

  private async findBookingForProvider(bookingId: string, user: any) {
    const actor = this.access.ensureAuthenticatedActor(user);
    await this.access.authorizeBooking(actor, 'booking:accept', bookingId);

    const booking = await this.bookingRepo.findOne({
      where: { id: bookingId },
      relations: ['provider', 'provider.user', 'services', 'client'],
    });
    if (!booking) throw new NotFoundException('Booking not found');

    return booking;
  }

  private async transitionStatusWithTx(
    bookingId: string,
    allowedFrom: BookingStatus[],
    targetStatus: BookingStatus,
    apply: (booking: Booking) => void,
  ): Promise<void> {
    const useTransaction = !!this.dataSource;

    if (useTransaction && this.dataSource) {
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        const manager = queryRunner.manager;
        const repo = manager.getRepository(Booking);

        const booking = await repo.findOne({ where: { id: bookingId } });
        if (!booking) throw new NotFoundException('Booking not found');

        if (!allowedFrom.includes(booking.status)) {
          throw new BadRequestException(`Invalid status transition from ${booking.status}`);
        }

        apply(booking);
        await repo.save(booking);
        await queryRunner.commitTransaction();
      } catch (err) {
        await queryRunner.rollbackTransaction();
        throw err;
      } finally {
        await queryRunner.release();
      }
    } else {
      const booking = await this.bookingRepo.findOne({ where: { id: bookingId } });
      if (!booking) throw new NotFoundException('Booking not found');

      if (!allowedFrom.includes(booking.status)) {
        throw new BadRequestException(`Invalid status transition from ${booking.status}`);
      }

      apply(booking);
      await this.bookingRepo.save(booking);
    }
  }

  async acceptBooking(id: string, user: any) {
    const preCheck = await this.findBookingForProvider(id, user);
    if (preCheck.status === BookingStatus.CONFIRMED) {
      return this.findOne(id, user);
    }

    let notificationTasks: Array<{ context: string; payload: NotificationPayload }> = [];

    try {
      await this.transitionStatusWithTx(
        id,
        [BookingStatus.PENDING],
        BookingStatus.CONFIRMED,
        (b) => {
          b.status = BookingStatus.CONFIRMED;
        },
      );
    } catch (e) {
      if (e instanceof BadRequestException) {
        throw new BadRequestException('Nur ausstehende Buchungen können bestätigt werden.');
      }
      throw e;
    }

    const bookingAfter = await this.loadFullBooking(id);
    if (bookingAfter?.provider) {
      notificationTasks.push({
        context: 'booking acceptance',
        payload: {
          userId: bookingAfter.clientId,
          type: 'booking_confirmed',
          titleDe: 'Buchung bestätigt ✓',
          titleEn: 'Booking Confirmed ✓',
          bodyDe: `Dein Termin mit ${bookingAfter.provider.businessName} am ${bookingAfter.scheduledDate} wurde bestätigt`,
          bodyEn: `Your appointment with ${bookingAfter.provider.businessName} on ${bookingAfter.scheduledDate} is confirmed`,
          data: { screen: `/(client)/appointments/${bookingAfter.id}`, bookingId: bookingAfter.id },
        },
      });
    }

    if (notificationTasks.length > 0 && bookingAfter) {
      try {
        await this.fireNotificationsAndUpdateFlags(bookingAfter.id, notificationTasks);
      } catch (err) {
        this.logger.error(
          `Notification dispatch failed for booking ${bookingAfter.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return this.findOne(id, user);
  }

  async declineBooking(id: string, user: any) {
    const preCheck = await this.findBookingForProvider(id, user);
    if (preCheck.status === BookingStatus.CANCELLED) {
      return this.findOne(id, user);
    }

    try {
      await this.transitionStatusWithTx(
        id,
        [BookingStatus.PENDING],
        BookingStatus.CANCELLED,
        (b) => {
          b.status = BookingStatus.CANCELLED;
          b.cancelledBy = CancelledBy.PROVIDER;
          b.cancelledAt = new Date();
        },
      );
    } catch (e) {
      if (e instanceof BadRequestException) {
        throw new BadRequestException('Nur ausstehende Buchungen können abgelehnt werden.');
      }
      throw e;
    }

    const bookingAfter = await this.loadFullBooking(id);
    if (bookingAfter?.provider) {
      try {
        await this.fireNotificationsAndUpdateFlags(bookingAfter.id, [
          {
            context: 'booking decline',
            payload: {
              userId: bookingAfter.clientId,
              type: 'booking_declined',
              titleDe: 'Buchung abgelehnt',
              titleEn: 'Booking Declined',
              bodyDe: `${bookingAfter.provider.businessName} kann deinen Termin am ${bookingAfter.scheduledDate} leider nicht wahrnehmen`,
              bodyEn: `${bookingAfter.provider.businessName} cannot take your appointment on ${bookingAfter.scheduledDate}`,
              data: { screen: `/(client)/appointments/${bookingAfter.id}`, bookingId: bookingAfter.id },
            },
          },
        ]);
      } catch (err) {
        this.logger.error(
          `Notification dispatch failed for booking ${bookingAfter.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return this.findOne(id, user);
  }

  async startBooking(id: string, user: any) {
    const preCheck = await this.findBookingForProvider(id, user);
    if (preCheck.status === BookingStatus.IN_PROGRESS) {
      return this.findOne(id, user);
    }

    if (preCheck.scheduledDate && preCheck.scheduledTime) {
      const scheduledUtcMs = berlinWallClockToUtcMs(preCheck.scheduledDate, preCheck.scheduledTime);
      const earliestStartMs = scheduledUtcMs - 30 * 60 * 1000;
      if (Date.now() < earliestStartMs) {
        throw new BadRequestException(
          'Der Termin kann erst 30 Minuten vor der geplanten Zeit gestartet werden.',
        );
      }
    }

    try {
      await this.transitionStatusWithTx(
        id,
        [BookingStatus.CONFIRMED],
        BookingStatus.IN_PROGRESS,
        (b) => {
          b.status = BookingStatus.IN_PROGRESS;
        },
      );
    } catch (e) {
      if (
        e instanceof BadRequestException &&
        typeof (e as any).message === 'string' &&
        (e as any).message.startsWith('Invalid status transition')
      ) {
        throw new BadRequestException('Nur bestätigte Buchungen können gestartet werden.');
      }
      throw e;
    }

    return this.findOne(id, user);
  }

  async completeBooking(id: string, user: any) {
    const preCheck = await this.findBookingForProvider(id, user);
    if (preCheck.status === BookingStatus.COMPLETED) {
      return this.findOne(id, user);
    }

    let notificationTasks: Array<{ context: string; payload: NotificationPayload }> = [];

    try {
      await this.transitionStatusWithTx(
        id,
        [BookingStatus.IN_PROGRESS],
        BookingStatus.COMPLETED,
        (b) => {
          b.status = BookingStatus.COMPLETED;
        },
      );
    } catch (e) {
      if (e instanceof BadRequestException) {
        throw new BadRequestException('Nur laufende Buchungen können abgeschlossen werden.');
      }
      throw e;
    }

    const bookingAfter = await this.loadFullBooking(id);
    if (bookingAfter?.provider) {
      notificationTasks.push({
        context: 'booking completion',
        payload: {
          userId: bookingAfter.clientId,
          type: 'booking_completed',
          titleDe: 'Termin abgeschlossen — Bewertung abgeben?',
          titleEn: 'Appointment done — Leave a review?',
          bodyDe: `Wie war dein Termin mit ${bookingAfter.provider.businessName}? Jetzt bewerten!`,
          bodyEn: `How was your appointment with ${bookingAfter.provider.businessName}? Leave a review!`,
          data: { screen: `/(client)/review/${bookingAfter.id}`, bookingId: bookingAfter.id },
        },
      });
    }

    if (notificationTasks.length > 0 && bookingAfter) {
      try {
        await this.fireNotificationsAndUpdateFlags(bookingAfter.id, notificationTasks);
      } catch (err) {
        this.logger.error(
          `Notification dispatch failed for booking ${bookingAfter.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return this.findOne(id, user);
  }
}
