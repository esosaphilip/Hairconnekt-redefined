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
import { AcceptBookingDto } from './dto/accept-booking.dto';
import { ReassignBookingStaffDto } from './dto/reassign-booking-staff.dto';
import { BulkCompleteBookingsDto } from './dto/bulk-complete-bookings.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { AccessService } from '../authorization/access.service';
import { berlinWallClockToUtcMs, getBerlinToday } from '../common/utils/berlin-time.util';
import { StaffService } from '../providers/staff.service';
import { StaffMailService } from '../providers/staff-mail.service';
import { providerDayLockKey } from '../providers/staff-constants';
import { toBookingResponse } from './booking-response.mapper';

type NotificationPayload = Parameters<NotificationsService['sendToUser']>[0];

/**
 * HAI-14: thrown inside accept/reassign/reschedule transactions when the person is not
 * free, so the 409 (which needs `alternatives`) is built AFTER the transaction released
 * its connection — the same ordering rule as create (HAI-14 Fix 24).
 */
class StaffNotAvailableException extends Error {
  constructor(readonly staffId: string) {
    super('STAFF_NOT_AVAILABLE');
    this.name = 'StaffNotAvailableException';
  }
}

/**
 * HAI-14: thrown inside accept when the booking already had a person (non-legacy) but
 * nobody is free any more — the booking must NOT be confirmed. Distinct from
 * `StaffNotAvailableException` so the route answers 409 `NO_STAFF_AVAILABLE`.
 */
class NoStaffAvailableException extends Error {
  constructor() {
    super('NO_STAFF_AVAILABLE');
    this.name = 'NoStaffAvailableException';
  }
}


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
    private readonly staffMailService: StaffMailService,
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

  /**
   * HAI-14 / HAI-17: runs `work` in a transaction that first takes the provider-day
   * lock(s) for every given date, on either write path (real DataSource, or the repository
   * connection when the service was constructed without one — mirrored by the tests).
   *
   * HAI-17: a move takes the locks for BOTH the booking's current day and its new day, so
   * a concurrent create on the new day cannot double-book the person. Every key comes from
   * the one shared builder (`providerDayLockKey`, inside `acquireProviderDayXactLock`);
   * duplicate dates collapse to one lock and the dates are acquired in **sorted** order,
   * so two crossing reschedules (A→B, B→A) can never deadlock.
   */
  private async runWithProviderDayLocks<T>(
    providerId: string,
    scheduledDates: string[],
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    const manager =
      (this.dataSource as DataSource | undefined) ?? this.bookingRepo.manager.connection;
    const queryRunner = manager.createQueryRunner();
    // HAI-16 §A.6: connect/startTransaction are inside the try so a failure to open the
    // transaction can never leak the runner; rollback only when it actually started.
    let started = false;
    try {
      await queryRunner.connect();
      await queryRunner.startTransaction();
      started = true;
      for (const date of [...new Set(scheduledDates)].sort()) {
        await this.acquireProviderDayXactLock(queryRunner.manager, providerId, date);
      }
      const result = await work(queryRunner.manager);
      await queryRunner.commitTransaction();
      return result;
    } catch (err) {
      if (started) {
        try {
          await queryRunner.rollbackTransaction();
        } catch {
          // The original error is the one that matters; a rollback failure must not hide it.
        }
      }
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  /** HAI-14: single-day case of `runWithProviderDayLocks` (accept, reassign). */
  private runWithProviderDayLock<T>(
    providerId: string,
    scheduledDate: string,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return this.runWithProviderDayLocks(providerId, [scheduledDate], work);
  }

  /**
   * HAI-16 §A.1/§A.2: read the booking with a row lock (`SELECT … FOR UPDATE`) inside the
   * provider-day lock and hand the FRESH row to `work`. Callers must use only this row
   * (its `scheduledDate`, `scheduledTime`, `staffId`, `status`), never a value read before
   * the lock.
   *
   * If the row's `scheduledDate` no longer matches `lockedDate` — a concurrent move — the
   * lock is retried once on the row's current date. If it moved again the booking is 409
   * `BOOKING_CHANGED`, so the caller reloads instead of writing a stale slot.
   */
  private async withLockedBooking<T>(
    bookingId: string,
    providerId: string,
    lockedDate: string,
    work: (row: Booking, manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    type Attempt = { done: true; value: T } | { done: false; date: string };

    const runOnce = (date: string): Promise<Attempt> =>
      this.runWithProviderDayLock(providerId, date, async (manager): Promise<Attempt> => {
        const row = await manager.getRepository(Booking).findOne({
          where: { id: bookingId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!row) throw new NotFoundException('Booking not found');
        if (row.scheduledDate !== date) {
          return { done: false, date: row.scheduledDate };
        }
        return { done: true, value: await work(row, manager) };
      });

    const first = await runOnce(lockedDate);
    if (first.done) return first.value;

    const second = await runOnce(first.date);
    if (second.done) return second.value;

    throw new ConflictException({
      message: 'Der Termin wurde gerade geändert. Bitte neu laden.',
      errorCode: 'BOOKING_CHANGED',
    });
  }

  /**
   * HAI-17: the reschedule path. A move to another day must hold the provider-day lock for
   * BOTH the booking's current date (`expectedDate`, read before the lock) and the new date
   * (`targetDate`) — otherwise a create on the new day could slip in between the new-slot
   * check and the save and double-book the person. Both keys are taken in one transaction
   * in sorted order (see `runWithProviderDayLocks`).
   *
   * The row is read `FOR UPDATE`; if its `scheduledDate` no longer equals `expectedDate`
   * (a concurrent move) the lock is retried once on the row's new current date, still
   * holding the target date. If it moved again the booking is 409 `BOOKING_CHANGED`.
   */
  private async withLockedBookingForMove<T>(
    bookingId: string,
    providerId: string,
    expectedDate: string,
    targetDate: string,
    work: (row: Booking, manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    type Attempt = { done: true; value: T } | { done: false; date: string };

    const runOnce = (lockedDate: string): Promise<Attempt> =>
      this.runWithProviderDayLocks(
        providerId,
        [lockedDate, targetDate],
        async (manager): Promise<Attempt> => {
          const row = await manager.getRepository(Booking).findOne({
            where: { id: bookingId },
            lock: { mode: 'pessimistic_write' },
          });
          if (!row) throw new NotFoundException('Booking not found');
          if (row.scheduledDate !== lockedDate) {
            return { done: false, date: row.scheduledDate };
          }
          return { done: true, value: await work(row, manager) };
        },
      );

    const first = await runOnce(expectedDate);
    if (first.done) return first.value;

    const second = await runOnce(first.date);
    if (second.done) return second.value;

    throw new ConflictException({
      message: 'Der Termin wurde gerade geändert. Bitte neu laden.',
      errorCode: 'BOOKING_CHANGED',
    });
  }

  /**
   * HAI-14: the 409 for a person who is not free. `alternatives` are computed on fresh
   * connections, so callers must invoke this only after their transaction released.
   */
  private async staffNotAvailableError(
    providerId: string,
    scheduledDate: string,
    scheduledTime: string,
    serviceIds: string[],
    staffId: string,
  ): Promise<ConflictException> {
    let alternatives: Array<{ date: string; time: string }> | null = null;
    try {
      alternatives = await this.staffService.alternativesForTakenSlot(
        providerId,
        scheduledDate,
        serviceIds,
        staffId,
        this.timeToMinutes(scheduledTime),
      );
    } catch {
      alternatives = null;
    }

    const message = 'Dieses Teammitglied ist zu dieser Zeit nicht verfügbar.';
    return new ConflictException(
      alternatives
        ? { message, errorCode: 'STAFF_NOT_AVAILABLE', alternatives }
        : { message, errorCode: 'STAFF_NOT_AVAILABLE' },
    );
  }

  /**
   * HAI-14: a team reschedule must keep the assigned person free at the new slot
   * (excluding the booking itself) and must NOT apply the provider-wide conflict check —
   * another person's booking at that time is fine. Classic or unassigned bookings keep
   * the provider-wide check unchanged. Runs inside the caller's provider-day lock.
   */
  private async applyRescheduleConflictCheck(
    manager: EntityManager,
    repo: Repository<Booking>,
    providerId: string,
    staffId: string | null,
    scheduledDate: string,
    scheduledTime: string,
    serviceIds: string[],
    serviceDurationMin: number,
    bufferMin: number,
    newStartMinutes: number,
    newEndMinutes: number,
    excludeBookingId: string,
  ): Promise<void> {
    if (staffId) {
      const check = await this.staffService.isStaffFreeForBooking(
        providerId,
        scheduledDate,
        scheduledTime,
        serviceIds,
        serviceDurationMin,
        bufferMin,
        staffId,
        excludeBookingId,
        manager,
      );
      if (check.teamMode) {
        if (!check.free) throw new StaffNotAvailableException(staffId);
        return;
      }
    }

    await this.assertNoBookingConflict(
      repo,
      providerId,
      scheduledDate,
      newStartMinutes,
      newEndMinutes,
      bufferMin,
      excludeBookingId,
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
      // Spec 1.0.7 §3.3: with auto-accept a replayed POST would otherwise create a second
      // CONFIRMED booking, so an existing CONFIRMED row is a replay too.
      .andWhere('booking.status IN (:...statuses)', {
        statuses: [BookingStatus.PENDING, BookingStatus.CONFIRMED],
      });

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
      relations: ['services', 'provider', 'provider.user', 'client', 'staff'],
    });
  }

  /**
   * Spec 1.0.7 §3.3: the ONE place that maps the provider's auto-accept setting to a new
   * booking's initial status, shared by both create write paths so they can never drift.
   * Auto-accept on → the booking is created CONFIRMED; off → today's PENDING request.
   */
  private initialBookingStatus(provider: { autoAcceptBookings?: boolean }): BookingStatus {
    return provider.autoAcceptBookings === true ? BookingStatus.CONFIRMED : BookingStatus.PENDING;
  }

  /**
   * HAI-54 #4: a NEW booking must not use a service that is no longer active. This runs after
   * the idempotent replay lookup so a replay of an existing booking still succeeds even when
   * its service was deactivated after the first request.
   */
  private assertServicesActive(services: Service[]): void {
    if (services.some((service) => !service.isActive)) {
      throw new BadRequestException(
        'Eine oder mehrere Leistungen gehören nicht zu diesem Anbieter.',
      );
    }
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

    // HAI-53 #1 / HAI-54 #4: only this provider's OWN services may be booked. Without the
    // provider filter a client could send provider A with provider B's service ids and get
    // B's prices/durations on an A booking — with auto-accept it would even be committed
    // CONFIRMED on the spot. The ownership check runs here, BEFORE the idempotent replay
    // lookup; the `isActive` check is deferred (see `assertServicesActive`) so a replay of an
    // existing booking still succeeds when its service was deactivated after the first request.
    const services = await this.serviceRepo.findBy({
      id: In(serviceIds),
      providerId,
    });
    if (services.length !== serviceIds.length) {
      throw new BadRequestException(
        'Eine oder mehrere Leistungen gehören nicht zu diesem Anbieter.',
      );
    }

    const providerData = await this.providerRepo.findOne({
      where: { id: providerId },
      select: ['id', 'bufferMinutes', 'identityVerifiedAt', 'providerType', 'autoAcceptBookings'],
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

    // HAI-53 #2: decide the confirm side effects from THIS operation's own decision, set
    // where the status is set — not from a later read another request could have changed.
    const autoConfirmed = this.initialBookingStatus(providerData) === BookingStatus.CONFIRMED;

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
      let released = false;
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

        // HAI-54 #4: no replay → a NEW booking must not use an inactive service.
        this.assertServicesActive(services);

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
          status: this.initialBookingStatus(providerData),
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
          // HAI-16 §B.7: start the team request-expiry clock.
          pendingSince: new Date(),
          ...(addressSnapshot || {}),
        });

        const saved = await manager.getRepository(Booking).save(booking);
        savedBookingId = saved.id;

        await queryRunner.commitTransaction();
      } catch (err) {
        await queryRunner.rollbackTransaction();
        // HAI-14 Fix 24: release the runner BEFORE building the 409, so the conflict
        // handler never holds a pool connection while `slotConflictError` opens its own.
        await queryRunner.release();
        released = true;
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
        if (!released) await queryRunner.release();
      }
    } else {
      const nonTxDs = this.bookingRepo.manager.connection;
      const nonTxQr = nonTxDs.createQueryRunner();
      await nonTxQr.connect();
      await nonTxQr.startTransaction();
      let released = false;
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

        // HAI-54 #4: no replay → a NEW booking must not use an inactive service.
        this.assertServicesActive(services);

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
          status: this.initialBookingStatus(providerData),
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
          // HAI-16 §B.7: start the team request-expiry clock.
          pendingSince: new Date(),
          ...(addressSnapshot || {}),
        });

        const saved = await nonTxManager.getRepository(Booking).save(booking);
        savedBookingId = saved.id;
        await nonTxQr.commitTransaction();
      } catch (err) {
        await nonTxQr.rollbackTransaction();
        // HAI-14 Fix 24: same ordering as the transactional path — release first.
        await nonTxQr.release();
        released = true;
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
        if (!released) await nonTxQr.release();
      }
    }

    const fullBooking = await this.loadFullBooking(savedBookingId);
    // Spec 1.0.7 §3.3 / HAI-53 #2: `autoConfirmed` is the operation's own decision (above),
    // not a re-read of the row.

    if (fullBooking?.provider?.userId && fullBooking?.client) {
      notificationTasks.push({
        context: 'booking creation',
        payload: {
          userId: fullBooking.provider.userId,
          type: 'new_booking',
          titleDe: autoConfirmed ? 'Neue Buchung (automatisch bestätigt)' : 'Neue Buchungsanfrage',
          titleEn: autoConfirmed ? 'New booking (confirmed automatically)' : 'New Booking Request',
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

    // Spec 1.0.7 §3.3: an auto-confirmed create fires the SAME client push + staff mail as a
    // manual accept, through the shared side-effect method, after the row committed.
    if (autoConfirmed) {
      await this.runConfirmedBookingSideEffects(savedBookingId);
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
      relations: ['provider', 'provider.user', 'services', 'client', 'staff'],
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
      relations: ['provider', 'provider.user', 'services', 'client', 'staff'],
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
    const serviceIds = (initialBooking.services ?? []).map((s) => s.id);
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

    let notificationTasks: Array<{ context: string; payload: NotificationPayload }> = [];

    // Spec 1.0.7 §3.3 / HAI-14 / HAI-16 §A.1 / HAI-17: the same provider-day lock as
    // create, on either write path. A move takes the locks for the booking's current day
    // (`initialBooking.scheduledDate`) AND the new day, so a create on the new day cannot
    // slip in between the new-slot check and the save. The booking is re-read FOR UPDATE
    // inside the locks; the status and the assigned person used below come from that fresh
    // row, never from the read above. A concurrent day move retries once on the row's new
    // date (§A.2).
    let rescheduleStaffId: string | null = initialBooking.staffId;
    // HAI-53 #2: whether THIS operation confirmed the moved booking — decided where the
    // status is set below, used for the owner copy and the confirm side effects. A booking
    // that was already CONFIRMED only counts when this move confirmed it again.
    let autoConfirmedHere = false;

    try {
      await this.withLockedBookingForMove(
        id,
        initialBooking.providerId,
        initialBooking.scheduledDate,
        dto.scheduledDate,
        async (booking, manager) => {
          if (!allowedStatuses.includes(booking.status)) {
            throw new BadRequestException('Dieser Termin kann nicht verschoben werden.');
          }
          rescheduleStaffId = booking.staffId;

          const repo = manager.getRepository(Booking);

          await this.applyRescheduleConflictCheck(
            manager,
            repo,
            initialBooking.providerId,
            booking.staffId,
            dto.scheduledDate,
            dto.scheduledTime,
            serviceIds,
            serviceDurationMin,
            bufferMin,
            newStartMinutes,
            newEndMinutes,
            id,
          );

          booking.scheduledDate = dto.scheduledDate;
          booking.scheduledTime = dto.scheduledTime;

          // HAI-54 #2 / HAI-55: auto-confirm only when the booking still has at least one
          // service and every service belongs to this provider and is active. A booking with
          // no service at all (`every` is vacuously true for an empty list) — or holding a
          // foreign or deactivated service — falls back to today's PENDING so the owner decides.
          const bookingServices = initialBooking.services ?? [];
          const servicesBookable =
            bookingServices.length > 0 &&
            bookingServices.every(
              (service) =>
                service.providerId === initialBooking.providerId && service.isActive,
            );

          if (initialBooking.provider?.autoAcceptBookings === true && servicesBookable) {
            // Spec 1.0.7 §3.3: an auto-accept provider keeps the moved booking CONFIRMED,
            // re-running the accept-style staff check inside the same locks. If that confirm
            // step fails the move stays and the booking falls back to today's PENDING — the
            // booking is never lost.
            //
            // HAI-53 #4: only the *staff-availability* failures (nobody free) fall back to
            // PENDING. Any other error — a database failure, for instance — must be rethrown
            // so it surfaces as a real error instead of being hidden behind a broken-
            // transaction save (25P02). `resolveStaffForConfirm` is called with a null
            // requested staff id, so `StaffNotAvailableException` cannot be thrown here.
            try {
              const resolvedStaffId = await this.resolveStaffForConfirm(
                manager,
                initialBooking.providerId,
                booking,
                serviceIds,
                serviceDurationMin,
                bufferMin,
                null,
              );
              // HAI-54 #1: for a legacy unassigned team booking `resolveStaffForConfirm`
              // returns null when nobody is free. That must NOT be stored CONFIRMED with no
              // person — throw so it falls back to PENDING (per-person absences are checked
              // by the engine). `acceptBooking`'s null behaviour is left unchanged.
              if (resolvedStaffId === null) throw new NoStaffAvailableException();
              if (resolvedStaffId !== undefined) booking.staffId = resolvedStaffId;
              booking.status = BookingStatus.CONFIRMED;
              autoConfirmedHere = true;
            } catch (err) {
              if (!(err instanceof NoStaffAvailableException)) throw err;
              booking.status = BookingStatus.PENDING;
              // HAI-16 §B.7: becoming PENDING again restarts the team request-expiry clock.
              booking.pendingSince = new Date();
            }
          } else {
            booking.status = BookingStatus.PENDING;
            // HAI-16 §B.7: becoming PENDING again restarts the team request-expiry clock.
            booking.pendingSince = new Date();
          }

          if (dto.reason) {
            booking.clientNotes = booking.clientNotes
              ? `${booking.clientNotes}\n\n[Reschedule Reason]: ${dto.reason}`
              : `[Reschedule Reason]: ${dto.reason}`;
          }

          await repo.save(booking);
        },
      );
    } catch (err) {
      if (err instanceof StaffNotAvailableException) {
        throw await this.staffNotAvailableError(
          initialBooking.providerId,
          dto.scheduledDate,
          dto.scheduledTime,
          serviceIds,
          err.staffId,
        );
      }
      if (this.isSlotUniqueViolation(err)) {
        // §A.5: staff writes answer STAFF_NOT_AVAILABLE, classic writes SLOT_TAKEN.
        if (rescheduleStaffId) {
          throw await this.staffNotAvailableError(
            initialBooking.providerId,
            dto.scheduledDate,
            dto.scheduledTime,
            serviceIds,
            rescheduleStaffId,
          );
        }
        throw await this.slotConflictError(
          initialBooking.providerId,
          dto.scheduledDate,
          dto.scheduledTime,
          serviceIds,
          initialBooking.requestedStaffId ?? null,
        );
      }
      throw err;
    }

    const bookingAfter = await this.loadFullBooking(id);
    if (bookingAfter?.provider?.userId && bookingAfter?.client) {
      notificationTasks.push({
        context: 'booking reschedule',
        payload: {
          userId: bookingAfter.provider.userId,
          type: 'booking_rescheduled',
          // HAI-53 #3: an auto-confirmed move tells the provider it is already confirmed
          // (no approval needed); the PENDING fallback keeps today's request wording.
          titleDe: autoConfirmedHere
            ? 'Termin verschoben (automatisch bestätigt)'
            : 'Terminverschiebung angefragt',
          titleEn: autoConfirmedHere
            ? 'Appointment moved (confirmed automatically)'
            : 'Reschedule Requested',
          bodyDe: autoConfirmedHere
            ? `${bookingAfter.client.firstName} hat den Termin auf ${dto.scheduledDate} um ${dto.scheduledTime} Uhr verschoben`
            : `${bookingAfter.client.firstName} möchte den Termin auf ${dto.scheduledDate} um ${dto.scheduledTime} Uhr verschieben`,
          bodyEn: autoConfirmedHere
            ? `${bookingAfter.client.firstName} moved the appointment to ${dto.scheduledDate} at ${dto.scheduledTime}`
            : `${bookingAfter.client.firstName} wants to reschedule to ${dto.scheduledDate} at ${dto.scheduledTime}`,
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

    // Spec 1.0.7 §3.3 / HAI-53 #2: a reschedule fires the same client push + staff mail only
    // when THIS move confirmed it (the staff mail decides „verschoben" vs „neu zugeteilt").
    if (autoConfirmedHere && bookingAfter) {
      await this.runConfirmedBookingSideEffects(bookingAfter.id);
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

    // HAI-18 §5: a mailed booking that ends as CANCELLED tells the person „storniert".
    await this.staffMailService.onBookingCancelled(id);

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

  /**
   * Spec 1.0.7 §3.3: the team-person decision shared by `acceptBooking` and the reschedule
   * re-confirm, so the two can never drift. Given the FRESH booking row it returns the
   * staff id to store (`undefined` = leave the stored person untouched, e.g. a classic
   * provider). A stored person who is still free stays; if free is false a free person is
   * picked (or `NoStaffAvailable`); a legacy booking with nobody gets a pick.
   */
  private async resolveStaffForConfirm(
    manager: EntityManager,
    providerId: string,
    row: Booking,
    serviceIds: string[],
    serviceDurationMin: number,
    bufferMin: number,
    requestedStaffId: string | null,
  ): Promise<string | null | undefined> {
    const assignedStaffId = row.staffId;
    // `undefined` means "leave the stored person untouched" (classic providers).
    let resolvedStaffId: string | null | undefined = undefined;

    if (requestedStaffId) {
      const check = await this.staffService.isStaffFreeForBooking(
        providerId, row.scheduledDate, row.scheduledTime, serviceIds,
        serviceDurationMin, bufferMin, requestedStaffId, row.id, manager,
      );
      if (check.teamMode) {
        if (!check.eligible) {
          throw new BadRequestException(
            'Dieses Teammitglied ist für diesen Termin nicht verfügbar.',
          );
        }
        if (!check.free) throw new StaffNotAvailableException(requestedStaffId);
        resolvedStaffId = requestedStaffId;
      }
    } else if (assignedStaffId) {
      const check = await this.staffService.isStaffFreeForBooking(
        providerId, row.scheduledDate, row.scheduledTime, serviceIds,
        serviceDurationMin, bufferMin, assignedStaffId, row.id, manager,
      );
      if (check.teamMode) {
        if (check.free) {
          resolvedStaffId = assignedStaffId;
        } else {
          const pick = await this.staffService.pickFreeStaffForBooking(
            providerId, row.scheduledDate, row.scheduledTime, serviceIds,
            serviceDurationMin, bufferMin, row.id, manager,
          );
          if (!pick.staffId) throw new NoStaffAvailableException();
          resolvedStaffId = pick.staffId;
        }
      }
    } else {
      // Legacy booking (no person yet): auto-pick when a team is available, but a legacy
      // booking that finds nobody stays NULL and is still confirmed.
      const pick = await this.staffService.pickFreeStaffForBooking(
        providerId, row.scheduledDate, row.scheduledTime, serviceIds,
        serviceDurationMin, bufferMin, row.id, manager,
      );
      if (pick.teamMode) resolvedStaffId = pick.staffId ?? null;
    }

    return resolvedStaffId;
  }

  /**
   * Spec 1.0.7 §3.3: the post-commit side effects a CONFIRMED booking always triggers — the
   * client push („Buchung bestätigt ✓") and the HAI-18 staff e-mail state-sync. Shared by
   * `acceptBooking` and the auto-confirmed create, so both fire exactly the same things.
   */
  private async runConfirmedBookingSideEffects(bookingId: string): Promise<void> {
    let notificationTasks: Array<{ context: string; payload: NotificationPayload }> = [];

    const bookingAfter = await this.loadFullBooking(bookingId);
    // HAI-54 #5: push „Buchung bestätigt" only when the reloaded row is still CONFIRMED — a
    // booking cancelled in between must not tell the client it was confirmed. The staff mail
    // below already decides its own copy from the fresh row.
    if (bookingAfter?.provider && bookingAfter.status === BookingStatus.CONFIRMED) {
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

    // HAI-18 §5: after the confirmation committed, decide new/moved/reassigned against the
    // fresh row + the `staffEmailed*` record. Fire-and-forget, never fails this action.
    await this.staffMailService.onBookingStateChanged(bookingId);
  }

  async acceptBooking(id: string, user: any, dto?: AcceptBookingDto) {
    const preCheck = await this.findBookingForProvider(id, user);
    if (preCheck.status === BookingStatus.CONFIRMED) {
      return this.findOne(id, user);
    }

    const providerId = preCheck.providerId;
    const serviceIds = (preCheck.services ?? []).map((s) => s.id);
    const bufferMin = preCheck.provider?.bufferMinutes ?? 0;
    const serviceDurationMin = this.sumServiceDurationMin(preCheck.services ?? []);
    const requestedStaffId = dto?.staffId ? dto.staffId.toLowerCase() : null;
    // HAI-16 §A.1: only used for the error body when no fresh row was read.
    let errorDate = preCheck.scheduledDate;
    let errorTime = preCheck.scheduledTime;
    let didConfirm = false;

    try {
      // HAI-16 §A.1: read the booking FOR UPDATE inside the provider-day lock; every
      // check below uses that fresh row, never the pre-lock `preCheck`.
      await this.withLockedBooking(id, providerId, preCheck.scheduledDate, async (row, manager) => {
        errorDate = row.scheduledDate;
        errorTime = row.scheduledTime;

        // §A.3: a concurrent accept already confirmed it — return without a second push.
        if (row.status === BookingStatus.CONFIRMED) return;
        if (row.status !== BookingStatus.PENDING) {
          throw new BadRequestException('Nur ausstehende Buchungen können bestätigt werden.');
        }

        // §A.3: the default assignee is the FRESH row's person, so an accept without an
        // override never undoes a reassignment that landed before the lock. The person
        // decision lives in the shared helper (also used by the reschedule re-confirm).
        const resolvedStaffId = await this.resolveStaffForConfirm(
          manager, providerId, row, serviceIds, serviceDurationMin, bufferMin, requestedStaffId,
        );

        if (resolvedStaffId !== undefined) row.staffId = resolvedStaffId;
        row.status = BookingStatus.CONFIRMED;
        await manager.getRepository(Booking).save(row);
        didConfirm = true;
      });
    } catch (e) {
      if (e instanceof StaffNotAvailableException) {
        throw await this.staffNotAvailableError(
          providerId, errorDate, errorTime, serviceIds, e.staffId,
        );
      }
      if (e instanceof NoStaffAvailableException) {
        throw new ConflictException({
          message: 'Zurzeit ist kein Teammitglied für diesen Termin verfügbar.',
          errorCode: 'NO_STAFF_AVAILABLE',
        });
      }
      if (this.isSlotUniqueViolation(e)) {
        // §A.5: the DB rejected the slot the engine thought was free — 409, never a 500.
        throw await this.staffNotAvailableError(
          providerId,
          errorDate,
          errorTime,
          serviceIds,
          requestedStaffId ?? preCheck.staffId ?? '',
        );
      }
      throw e;
    }

    // §A.3: never push a second confirmation when this call did not transition the row.
    if (!didConfirm) {
      return this.findOne(id, user);
    }

    // Spec 1.0.7 §3.3: client push + HAI-18 staff mail, shared with the auto-confirmed create.
    await this.runConfirmedBookingSideEffects(id);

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

    // HAI-18 §5: a mailed booking that ends as CANCELLED tells the person „storniert".
    await this.staffMailService.onBookingCancelled(id);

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

  /**
   * HAI-14 (`PATCH /providers/me/bookings/:id/staff`): move a PENDING or CONFIRMED
   * booking of the owner to another person. Team mode only (else 403 FEATURE_DISABLED).
   * Same validation + free check as accept; `requestedStaffId` is never touched.
   */
  async reassignBookingStaff(id: string, user: any, dto: ReassignBookingStaffDto) {
    const actor = this.access.ensureAuthenticatedActor(user);
    await this.access.authorizeBooking(actor, 'booking:accept', id);

    const booking = await this.bookingRepo.findOne({
      where: { id },
      relations: ['provider', 'services'],
    });
    if (!booking) throw new NotFoundException('Booking not found');

    const provider = await this.providerRepo.findOne({ where: { id: booking.providerId } });
    if (!provider || !(await this.staffService.isTeamModeProvider(provider))) {
      throw new ForbiddenException({
        message: 'Die Team-Funktion ist für diesen Betrieb nicht aktiviert.',
        errorCode: 'FEATURE_DISABLED',
      });
    }

    const serviceIds = (booking.services ?? []).map((s) => s.id);
    const bufferMin = booking.provider?.bufferMinutes ?? 0;
    const serviceDurationMin = this.sumServiceDurationMin(booking.services ?? []);
    const newStaffId = dto.staffId.toLowerCase();
    const newStaffName = await this.staffService.getStaffDisplayName(newStaffId);

    // HAI-16 §A.1/§A.4: every check uses the fresh locked row and the push decision uses
    // the LOCKED row's status; nothing is pushed when the person did not change.
    let changed = false;
    let pushStatus: BookingStatus = booking.status;
    let pushRequestedStaffId: string | null = booking.requestedStaffId;
    let errorDate = booking.scheduledDate;
    let errorTime = booking.scheduledTime;

    try {
      await this.withLockedBooking(id, booking.providerId, booking.scheduledDate, async (row, manager) => {
        errorDate = row.scheduledDate;
        errorTime = row.scheduledTime;
        pushStatus = row.status;
        pushRequestedStaffId = row.requestedStaffId;

        if (
          row.status !== BookingStatus.PENDING &&
          row.status !== BookingStatus.CONFIRMED
        ) {
          throw new ConflictException('Diese Buchung kann nicht umgeplant werden.');
        }

        if (row.staffId === newStaffId) {
          return;
        }

        const check = await this.staffService.isStaffFreeForBooking(
          booking.providerId,
          row.scheduledDate,
          row.scheduledTime,
          serviceIds,
          serviceDurationMin,
          bufferMin,
          newStaffId,
          id,
          manager,
        );
        if (!check.eligible) {
          throw new BadRequestException(
            'Dieses Teammitglied ist für diesen Termin nicht verfügbar.',
          );
        }
        if (!check.free) throw new StaffNotAvailableException(newStaffId);

        row.staffId = newStaffId;
        await manager.getRepository(Booking).save(row);
        changed = true;
      });
    } catch (err) {
      if (err instanceof StaffNotAvailableException) {
        throw await this.staffNotAvailableError(
          booking.providerId,
          errorDate,
          errorTime,
          serviceIds,
          err.staffId,
        );
      }
      if (this.isSlotUniqueViolation(err)) {
        // §A.5: the DB rejected the staff slot — 409 STAFF_NOT_AVAILABLE, never a 500.
        throw await this.staffNotAvailableError(
          booking.providerId, errorDate, errorTime, serviceIds, newStaffId,
        );
      }
      throw err;
    }

    // Rule 3 push (spec 1.0.7 §2): only when the client cares — confirmed, or the client
    // had chosen a person themselves. HAI-15 Fix 4 / HAI-16 §A.4: the LOCKED row's status
    // decides, and nothing is pushed when the person did not change.
    const shouldPush =
      changed &&
      (pushStatus === BookingStatus.CONFIRMED || pushRequestedStaffId != null);
    if (shouldPush && newStaffName) {
      try {
        await this.notificationsService.sendToUser({
          userId: booking.clientId,
          type: 'booking_staff_changed',
          titleDe: 'Neue Betreuung für deinen Termin',
          titleEn: 'New team member for your appointment',
          bodyDe: `Dein Termin ist jetzt bei ${newStaffName}.`,
          bodyEn: `Your appointment is now with ${newStaffName}.`,
          data: { screen: `/(client)/appointments/${booking.id}`, bookingId: booking.id },
        });
      } catch (err) {
        this.logger.error(
          `Notification dispatch failed for booking ${booking.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // HAI-18 §5: only when the person actually changed. A PENDING booking is back to
    // "request" (no mail) — the mail follows on the next confirmation or the cancellation.
    if (changed) {
      await this.staffMailService.onBookingStateChanged(id);
    }

    return this.findOne(id, user);
  }

  /**
   * HAI-14 (`POST /providers/me/bookings/complete`): complete many of the owner's
   * bookings in one call. Every id gets its own result so one bad id never stops the
   * others. Usable by classic providers too (same rule as the single complete).
   *
   * HAI-15 Fix 2: reuse the single-complete path so every side effect (the client
   * `booking_completed` push, status transitions, etc.) is identical. Errors are
   * mapped per id: not found / not the actor's booking → `NOT_FOUND`, wrong status →
   * `INVALID_STATUS`, anything else → `ERROR` (logged).
   */
  async bulkCompleteBookings(user: any, dto: BulkCompleteBookingsDto) {
    const actor = this.access.ensureAuthenticatedActor(user);
    const provider = await this.providerRepo.findOne({ where: { userId: actor.id } });
    if (!provider) throw new ForbiddenException('Nicht autorisiert.');

    const results: Array<
      | { bookingId: string; result: 'completed' }
      | { bookingId: string; error: 'NOT_FOUND' | 'INVALID_STATUS' | 'ERROR' }
    > = [];

    // HAI-16 §C.11: process each id exactly once even when the caller repeats it.
    for (const bookingId of [...new Set(dto.bookingIds)]) {
      try {
        await this.completeBooking(bookingId, user);
        results.push({ bookingId, result: 'completed' });
      } catch (e) {
        if (e instanceof NotFoundException || e instanceof ForbiddenException) {
          results.push({ bookingId, error: 'NOT_FOUND' });
        } else if (e instanceof BadRequestException) {
          results.push({ bookingId, error: 'INVALID_STATUS' });
        } else {
          this.logger.error(
            `Bulk complete failed for booking ${bookingId}: ${
              e instanceof Error ? e.message : String(e)
            }`,
          );
          results.push({ bookingId, error: 'ERROR' });
        }
      }
    }

    return { results };
  }
}
