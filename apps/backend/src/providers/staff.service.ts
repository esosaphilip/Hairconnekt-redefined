import {
  Injectable, ForbiddenException, NotFoundException, BadRequestException, ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, Between, MoreThanOrEqual, EntityManager } from 'typeorm';
import { Provider } from '../entities/provider.entity';
import { Service } from '../entities/service.entity';
import { Staff } from '../entities/staff.entity';
import { StaffSchedule } from '../entities/staff-schedule.entity';
import { TimeBlock } from '../entities/time-block.entity';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { AvailabilitySchedule } from '../entities/availability-schedule.entity';
import { User } from '../entities/user.entity';
import { isTeamFeatureEnabled } from '../common/utils/salon-team-mode.util';
import { getBerlinToday } from '../common/utils/berlin-time.util';
import { TEAM_PROVIDER_TYPES, staffHoursLockKey } from './staff-constants';
import { CreateStaffDto, UpdateStaffDto, CreateStaffAbsenceDto, StaffScheduleDayDto } from './dto/staff.dto';

interface DayHours {
  isOpen: boolean;
  openTime: string | null;
  closeTime: string | null;
}

export interface StaffBookingSummary {
  id: string;
  date: string;
  time: string;
  clientDisplayName: string | null;
  services: string[];
}

/** The repositories a staff/hours write runs with — the transaction's manager, or the injected ones. */
interface StaffRepos {
  staff: Repository<Staff>;
  staffSchedule: Repository<StaffSchedule>;
  service: Repository<Service>;
  timeBlock: Repository<TimeBlock>;
  booking: Repository<Booking>;
  availability: Repository<AvailabilitySchedule>;
}

@Injectable()
export class StaffService {
  constructor(
    @InjectRepository(Provider)
    private readonly providerRepo: Repository<Provider>,
    @InjectRepository(Staff)
    private readonly staffRepo: Repository<Staff>,
    @InjectRepository(StaffSchedule)
    private readonly staffScheduleRepo: Repository<StaffSchedule>,
    @InjectRepository(Service)
    private readonly serviceRepo: Repository<Service>,
    @InjectRepository(TimeBlock)
    private readonly timeBlockRepo: Repository<TimeBlock>,
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(AvailabilitySchedule)
    private readonly availabilityRepo: Repository<AvailabilitySchedule>,
  ) {}

  // ── shared helpers ────────────────────────────────────────────────────────

  private async getProviderForUser(userId: string): Promise<Provider> {
    const provider = await this.providerRepo.findOne({ where: { userId } });
    if (!provider) throw new NotFoundException('Kein Anbieterprofil gefunden.');
    return provider;
  }

  private reposFor(manager?: EntityManager): StaffRepos {
    return {
      staff: manager ? manager.getRepository(Staff) : this.staffRepo,
      staffSchedule: manager ? manager.getRepository(StaffSchedule) : this.staffScheduleRepo,
      service: manager ? manager.getRepository(Service) : this.serviceRepo,
      timeBlock: manager ? manager.getRepository(TimeBlock) : this.timeBlockRepo,
      booking: manager ? manager.getRepository(Booking) : this.bookingRepo,
      availability: manager
        ? manager.getRepository(AvailabilitySchedule)
        : this.availabilityRepo,
    };
  }

  /**
   * Fix HAI-9 #9: every write that touches staff hours or the salon hours runs inside one
   * transaction that first takes this provider's advisory lock. A staff save can therefore
   * never be validated against salon hours that change in between, and a failed schedule
   * save rolls the staff row back (fix #10).
   */
  private inStaffHoursTransaction<T>(
    providerId: string,
    work: (repos: StaffRepos) => Promise<T>,
  ): Promise<T> {
    return this.staffRepo.manager.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        staffHoursLockKey(providerId),
      ]);
      return work(this.reposFor(manager));
    });
  }

  /** Fix HAI-9 #3: only salon/barber providers may use the team endpoints. */
  private assertFeatureEnabled(provider: Provider): void {
    if (!isTeamFeatureEnabled(provider.id) || !TEAM_PROVIDER_TYPES.includes(provider.providerType)) {
      throw new ForbiddenException({
        message: 'Die Team-Funktion ist für diesen Betrieb nicht aktiviert.',
        errorCode: 'FEATURE_DISABLED',
      });
    }
  }

  private async findStaffOrFail(
    providerId: string,
    staffId: string,
    repos: StaffRepos,
  ): Promise<Staff> {
    const staff = await repos.staff.findOne({ where: { id: staffId, providerId } });
    if (!staff) throw new NotFoundException('Teammitglied nicht gefunden.');
    return staff;
  }

  private normalizeEmail(email?: string | null): string | null {
    if (email === undefined || email === null) return null;
    const trimmed = email.trim().toLowerCase();
    return trimmed === '' ? null : trimmed;
  }

  private toMinutes(time: string | null | undefined): number | null {
    if (!time) return null;
    const [h, m] = time.slice(0, 5).split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  }

  private minutesToTime(minutes: number): string {
    const h = Math.floor(minutes / 60).toString().padStart(2, '0');
    const m = (minutes % 60).toString().padStart(2, '0');
    return `${h}:${m}`;
  }

  private emailStatus(staff: Staff): 'none' | 'active' | 'off' {
    if (!staff.email) return 'none';
    if (staff.emailOptOutAt) return 'off';
    return 'active';
  }

  private clientDisplayName(client?: User | null): string | null {
    if (!client) return null;
    const first = client.firstName ?? '';
    const lastInitial = client.lastName ? `${client.lastName.charAt(0)}.` : '';
    const name = `${first}${lastInitial ? ` ${lastInitial}` : ''}`.trim();
    return name === '' ? null : name;
  }

  private serializeBookingSummary(booking: Booking): StaffBookingSummary {
    return {
      id: booking.id,
      date: booking.scheduledDate,
      time: (booking.scheduledTime ?? '').slice(0, 5),
      clientDisplayName: this.clientDisplayName(booking.client),
      services: (booking.services ?? []).map((s) => s.name),
    };
  }

  private async salonHoursByDay(providerId: string, repos: StaffRepos): Promise<Map<number, DayHours>> {
    const rows = await repos.availability.find({ where: { providerId } });
    const map = new Map<number, DayHours>();
    for (const row of rows) {
      map.set(row.dayOfWeek, {
        isOpen: row.isOpen,
        openTime: row.isOpen ? (row.openTime ? row.openTime.slice(0, 5) : null) : null,
        closeTime: row.isOpen ? (row.closeTime ? row.closeTime.slice(0, 5) : null) : null,
      });
    }
    return map;
  }

  private async validateServicesBelongToProvider(
    providerId: string,
    serviceIds: string[],
    repos: StaffRepos,
  ): Promise<Service[]> {
    const uniqueIds = Array.from(new Set(serviceIds));
    const found = await repos.service.find({ where: { id: In(uniqueIds), providerId } });
    if (found.length !== uniqueIds.length) {
      throw new BadRequestException(
        'Mindestens ein ausgewählter Service gehört nicht zu diesem Betrieb.',
      );
    }
    return found;
  }

  private validateScheduleAgainstSalonHours(
    salonByDay: Map<number, DayHours>,
    schedule: StaffScheduleDayDto[],
  ): void {
    const openDays = schedule.filter((d) => d.isOpen);
    if (openDays.length === 0) {
      throw new BadRequestException('Bitte lege mindestens einen Arbeitstag fest.');
    }

    for (const day of openDays) {
      const salon = salonByDay.get(day.dayOfWeek);
      if (!salon || !salon.isOpen) {
        throw new BadRequestException(
          'Die Arbeitszeiten müssen innerhalb der Öffnungszeiten des Salons liegen.',
        );
      }
      const salonOpen = this.toMinutes(salon.openTime);
      const salonClose = this.toMinutes(salon.closeTime);
      const staffOpen = this.toMinutes(day.openTime);
      const staffClose = this.toMinutes(day.closeTime);
      if (
        salonOpen === null ||
        salonClose === null ||
        staffOpen === null ||
        staffClose === null ||
        staffOpen >= staffClose ||
        staffOpen < salonOpen ||
        staffClose > salonClose
      ) {
        throw new BadRequestException(
          'Die Arbeitszeiten müssen innerhalb der Öffnungszeiten des Salons liegen.',
        );
      }
    }
  }

  private async saveStaffSchedule(
    staffId: string,
    days: StaffScheduleDayDto[],
    repos: StaffRepos,
  ): Promise<void> {
    for (const day of days) {
      let row = await repos.staffSchedule.findOne({
        where: { staffId, dayOfWeek: day.dayOfWeek },
      });
      if (!row) {
        row = repos.staffSchedule.create({ staffId, dayOfWeek: day.dayOfWeek });
      }
      row.isOpen = day.isOpen;
      row.openTime = day.isOpen ? (day.openTime ?? null) : null;
      row.closeTime = day.isOpen ? (day.closeTime ?? null) : null;
      await repos.staffSchedule.save(row);
    }
  }

  private buildWeeklySchedule(rows: StaffSchedule[]): Array<{
    dayOfWeek: number;
    isOpen: boolean;
    openTime: string | null;
    closeTime: string | null;
  }> {
    const byDay = new Map<number, StaffSchedule>();
    for (const row of rows) byDay.set(row.dayOfWeek, row);
    const result = [];
    for (let day = 0; day <= 6; day++) {
      const row = byDay.get(day);
      result.push({
        dayOfWeek: day,
        isOpen: row?.isOpen ?? false,
        openTime: row?.isOpen && row.openTime ? row.openTime.slice(0, 5) : null,
        closeTime: row?.isOpen && row.closeTime ? row.closeTime.slice(0, 5) : null,
      });
    }
    return result;
  }

  private async countFutureStaffBookings(
    staffId: string,
    today: string,
    repos: StaffRepos,
  ): Promise<number> {
    return repos.booking.count({
      where: {
        staffId,
        status: In([BookingStatus.PENDING, BookingStatus.CONFIRMED]),
        scheduledDate: MoreThanOrEqual(today),
      },
    });
  }

  private findFutureStaffBookings(
    staffId: string,
    today: string,
    repos: StaffRepos,
  ): Promise<Booking[]> {
    return repos.booking.find({
      where: {
        staffId,
        status: In([BookingStatus.PENDING, BookingStatus.CONFIRMED]),
        scheduledDate: MoreThanOrEqual(today),
      },
      relations: ['client', 'services'],
      order: { scheduledDate: 'ASC', scheduledTime: 'ASC' },
    });
  }

  private findStaffBookingsInRange(
    staffId: string,
    startDate: string,
    endDate: string,
    repos: StaffRepos,
  ): Promise<Booking[]> {
    return repos.booking.find({
      where: {
        staffId,
        status: In([BookingStatus.PENDING, BookingStatus.CONFIRMED]),
        scheduledDate: Between(startDate, endDate),
      },
      relations: ['client', 'services'],
      order: { scheduledDate: 'ASC', scheduledTime: 'ASC' },
    });
  }

  private async serializeStaff(
    staff: Staff,
    repos: StaffRepos,
  ): Promise<Record<string, unknown>> {
    const today = getBerlinToday();
    const scheduleRows = await repos.staffSchedule.find({ where: { staffId: staff.id } });
    const absences = await repos.timeBlock.find({
      where: { staffId: staff.id, endDate: MoreThanOrEqual(today) },
      order: { startDate: 'ASC' },
    });
    const upcomingBookingCount = await this.countFutureStaffBookings(staff.id, today, repos);

    return {
      id: staff.id,
      displayName: staff.displayName,
      avatarUrl: staff.avatarUrl ?? null,
      email: staff.email ?? null,
      emailStatus: this.emailStatus(staff),
      isOwner: staff.isOwner,
      isBookable: staff.isBookable,
      sortOrder: staff.sortOrder,
      services: (staff.services ?? []).map((s) => ({ id: s.id, name: s.name })),
      schedule: this.buildWeeklySchedule(scheduleRows),
      absences: absences.map((a) => ({
        id: a.id,
        startDate: a.startDate,
        endDate: a.endDate,
        reason: a.reason,
      })),
      upcomingBookingCount,
    };
  }

  private async getStaffItem(
    providerId: string,
    staffId: string,
    repos: StaffRepos,
  ): Promise<Record<string, unknown>> {
    const staff = await repos.staff.findOne({
      where: { id: staffId, providerId },
      relations: ['services'],
    });
    if (!staff) throw new NotFoundException('Teammitglied nicht gefunden.');
    return this.serializeStaff(staff, repos);
  }

  // ── endpoints ─────────────────────────────────────────────────────────────

  async listStaff(userId: string): Promise<Array<Record<string, unknown>>> {
    const provider = await this.getProviderForUser(userId);
    this.assertFeatureEnabled(provider);
    const repos = this.reposFor();

    const staffList = await repos.staff.find({
      where: { providerId: provider.id },
      relations: ['services'],
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });

    return Promise.all(staffList.map((staff) => this.serializeStaff(staff, repos)));
  }

  async createStaff(userId: string, dto: CreateStaffDto): Promise<Record<string, unknown>> {
    const provider = await this.getProviderForUser(userId);
    this.assertFeatureEnabled(provider);

    const email = this.normalizeEmail(dto.email);
    if (email && dto.emailConsent !== true) {
      throw new BadRequestException(
        'Für die Angabe einer E-Mail-Adresse ist die Einwilligung erforderlich.',
      );
    }

    // Fix HAI-9 #9/#10: validation and every write share one locked transaction, so the
    // schedule is checked against salon hours that cannot change in between and a failed
    // schedule save leaves no half-created staff member behind.
    return this.inStaffHoursTransaction(provider.id, async (repos) => {
      const services = await this.validateServicesBelongToProvider(
        provider.id,
        dto.serviceIds,
        repos,
      );
      const salonByDay = await this.salonHoursByDay(provider.id, repos);
      this.validateScheduleAgainstSalonHours(salonByDay, dto.schedule);

      let staffUserId: string | null = null;
      if (dto.isOwner === true) {
        if (email) {
          throw new BadRequestException('Der Inhaber-Eintrag darf keine E-Mail-Adresse haben.');
        }
        const existingOwner = await repos.staff.findOne({
          where: { providerId: provider.id, isOwner: true },
        });
        if (existingOwner) {
          throw new ConflictException('Es existiert bereits ein Inhaber-Eintrag.');
        }
        staffUserId = provider.userId;
      }

      const staff = repos.staff.create({
        providerId: provider.id,
        userId: staffUserId,
        isOwner: dto.isOwner === true,
        displayName: dto.displayName,
        avatarUrl: dto.avatarUrl ?? null,
        email,
        emailConsentAt: email ? new Date() : null,
        emailOptOutAt: null,
        isBookable: true,
        sortOrder: 0,
        services,
      });
      const saved = await repos.staff.save(staff);

      await this.saveStaffSchedule(saved.id, dto.schedule, repos);

      return this.getStaffItem(provider.id, saved.id, repos);
    });
  }

  async updateStaff(
    userId: string,
    staffId: string,
    dto: UpdateStaffDto,
  ): Promise<Record<string, unknown>> {
    const provider = await this.getProviderForUser(userId);
    this.assertFeatureEnabled(provider);

    // Fix HAI-9 #9: validation and every write share one locked transaction.
    return this.inStaffHoursTransaction(provider.id, async (repos) => {
      const staff = await this.findStaffOrFail(provider.id, staffId, repos);

      // Validate everything first, then persist.
      let services: Service[] | undefined;
      if (dto.serviceIds !== undefined) {
        services = await this.validateServicesBelongToProvider(provider.id, dto.serviceIds, repos);
      }
      if (dto.schedule !== undefined) {
        const salonByDay = await this.salonHoursByDay(provider.id, repos);
        this.validateScheduleAgainstSalonHours(salonByDay, dto.schedule);
      }

      if (dto.displayName !== undefined) {
        staff.displayName = dto.displayName;
      }
      if (dto.avatarUrl !== undefined) {
        staff.avatarUrl = dto.avatarUrl === '' ? null : dto.avatarUrl;
      }
      if (dto.isBookable !== undefined) {
        staff.isBookable = dto.isBookable;
      }
      if (dto.email !== undefined) {
        const email = this.normalizeEmail(dto.email);
        const stored = staff.email ?? null;

        // The owner entry never carries an e-mail (spec §2 rule 6, review HAI-8 #5).
        if (email && staff.isOwner) {
          throw new BadRequestException('Der Inhaber-Eintrag darf keine E-Mail-Adresse haben.');
        }

        if (!email) {
          // Cleared e-mail → clears consent and opt-out. "email": "" arrives as null (fix #7).
          staff.email = null;
          staff.emailConsentAt = null;
          staff.emailOptOutAt = null;
        } else if (email === stored) {
          // Unchanged e-mail: editing other fields must not fail. Only an explicit
          // consent re-confirms (and clears a previous opt-out).
          if (dto.emailConsent === true) {
            staff.emailConsentAt = new Date();
            staff.emailOptOutAt = null;
          }
        } else {
          // New e-mail → requires consent.
          if (dto.emailConsent !== true) {
            throw new BadRequestException(
              'Für die Angabe einer E-Mail-Adresse ist die Einwilligung erforderlich.',
            );
          }
          staff.email = email;
          staff.emailConsentAt = new Date();
          staff.emailOptOutAt = null;
        }
      }
      if (services !== undefined) {
        staff.services = services;
      }

      await repos.staff.save(staff);

      if (dto.schedule !== undefined) {
        await this.saveStaffSchedule(staff.id, dto.schedule, repos);
      }

      return this.getStaffItem(provider.id, staff.id, repos);
    });
  }

  async deleteStaff(userId: string, staffId: string): Promise<{ deleted: true }> {
    const provider = await this.getProviderForUser(userId);
    this.assertFeatureEnabled(provider);
    const repos = this.reposFor();
    const staff = await this.findStaffOrFail(provider.id, staffId, repos);

    const today = getBerlinToday();
    const futureBookings = await this.findFutureStaffBookings(staff.id, today, repos);
    if (futureBookings.length > 0) {
      throw new ConflictException({
        message: 'Dieses Teammitglied hat noch anstehende Termine.',
        errorCode: 'STAFF_HAS_FUTURE_BOOKINGS',
        bookings: futureBookings.map((b) => this.serializeBookingSummary(b)),
      });
    }

    await repos.staff.softRemove(staff);
    return { deleted: true };
  }

  async createAbsence(
    userId: string,
    staffId: string,
    dto: CreateStaffAbsenceDto,
  ): Promise<Record<string, unknown>> {
    const provider = await this.getProviderForUser(userId);
    this.assertFeatureEnabled(provider);
    const repos = this.reposFor();
    const staff = await this.findStaffOrFail(provider.id, staffId, repos);

    const startDate = dto.startDate.slice(0, 10);
    const endDate = dto.endDate.slice(0, 10);
    if (endDate < startDate) {
      throw new BadRequestException('Das Enddatum darf nicht vor dem Startdatum liegen.');
    }

    const block = repos.timeBlock.create({
      providerId: provider.id,
      staffId: staff.id,
      startDate,
      endDate,
      isAllDay: true,
      reason: dto.reason,
    });
    const saved = await repos.timeBlock.save(block);

    const conflicts = await this.findStaffBookingsInRange(staff.id, startDate, endDate, repos);

    return {
      id: saved.id,
      staffId: saved.staffId,
      startDate: saved.startDate,
      endDate: saved.endDate,
      isAllDay: saved.isAllDay,
      reason: saved.reason,
      conflicts: conflicts.map((b) => this.serializeBookingSummary(b)),
    };
  }

  async deleteAbsence(userId: string, staffId: string, blockId: string): Promise<void> {
    const provider = await this.getProviderForUser(userId);
    this.assertFeatureEnabled(provider);
    const repos = this.reposFor();
    const staff = await this.findStaffOrFail(provider.id, staffId, repos);

    const block = await repos.timeBlock.findOne({
      where: { id: blockId, staffId: staff.id, providerId: provider.id },
    });
    if (!block) throw new NotFoundException('Abwesenheit nicht gefunden.');
    await repos.timeBlock.remove(block);
  }

  async getSetupStatus(userId: string): Promise<{
    featureEnabled: boolean;
    teamMode: boolean;
    bookable: boolean;
    missing: string[];
  }> {
    const provider = await this.getProviderForUser(userId);
    const repos = this.reposFor();
    // Fix HAI-9 #3: other provider types report featureEnabled:false too, so the app
    // hides the Team menu.
    const featureEnabled =
      isTeamFeatureEnabled(provider.id) && TEAM_PROVIDER_TYPES.includes(provider.providerType);

    const staffList = await repos.staff.find({
      where: { providerId: provider.id },
      relations: ['services'],
    });

    const staffIds = staffList.map((s) => s.id);
    const scheduleRows = staffIds.length
      ? await repos.staffSchedule.find({ where: { staffId: In(staffIds) } })
      : [];

    const openDaysByStaff = new Map<string, number>();
    for (const row of scheduleRows) {
      if (row.isOpen) {
        openDaysByStaff.set(row.staffId, (openDaysByStaff.get(row.staffId) ?? 0) + 1);
      }
    }

    const teamMode = featureEnabled && staffList.length > 0;

    const missing: string[] = [];
    if (staffList.length === 0) missing.push('staff');
    const hasServices = staffList.some((s) => (s.services?.length ?? 0) > 0);
    if (!hasServices) missing.push('services');
    const hasHours = scheduleRows.some((r) => r.isOpen);
    if (!hasHours) missing.push('hours');

    const readyStaff = staffList.some(
      (s) =>
        s.isBookable &&
        (s.services?.length ?? 0) > 0 &&
        (openDaysByStaff.get(s.id) ?? 0) > 0,
    );
    const bookable = teamMode && readyStaff;

    return { featureEnabled, teamMode, bookable, missing };
  }

  /**
   * Spec §3.1 / §3.7: in team mode, when the salon hours change, clip every staff
   * member's working days to the new salon hours (a now-closed salon day closes the
   * staff day). The salon hours are read from the DB (the saved schedule), so a
   * weekday missing from the request keeps its saved salon hours. Returns the staff
   * whose schedule changed. Bookings are untouched.
   *
   * Fix HAI-9 #9: runs inside the caller's salon-hours transaction (`manager`), which
   * already holds the provider's advisory lock — never open a transaction here.
   */
  async clipStaffSchedulesToSalonHours(
    provider: Provider,
    manager: EntityManager,
  ): Promise<Array<{ id: string; displayName: string }>> {
    const repos = this.reposFor(manager);
    const staffList = await repos.staff.find({ where: { providerId: provider.id } });
    if (staffList.length === 0) return [];

    const salonByDay = await this.salonHoursByDay(provider.id, repos);

    const staffIds = staffList.map((s) => s.id);
    const scheduleRows = await repos.staffSchedule.find({ where: { staffId: In(staffIds) } });
    const rowsByStaff = new Map<string, StaffSchedule[]>();
    for (const row of scheduleRows) {
      const arr = rowsByStaff.get(row.staffId) ?? [];
      arr.push(row);
      rowsByStaff.set(row.staffId, arr);
    }

    const clipped: Array<{ id: string; displayName: string }> = [];

    for (const staff of staffList) {
      const rows = rowsByStaff.get(staff.id) ?? [];
      let changed = false;

      for (const row of rows) {
        if (!row.isOpen) continue;

        const salon = salonByDay.get(row.dayOfWeek);
        if (!salon || !salon.isOpen) {
          row.isOpen = false;
          row.openTime = null;
          row.closeTime = null;
          changed = true;
          continue;
        }

        const salonOpen = this.toMinutes(salon.openTime);
        const salonClose = this.toMinutes(salon.closeTime);
        const staffOpen = this.toMinutes(row.openTime);
        const staffClose = this.toMinutes(row.closeTime);

        if (salonOpen === null || salonClose === null || staffOpen === null || staffClose === null) {
          row.isOpen = false;
          row.openTime = null;
          row.closeTime = null;
          changed = true;
          continue;
        }

        const newOpen = Math.max(staffOpen, salonOpen);
        const newClose = Math.min(staffClose, salonClose);

        if (newOpen >= newClose) {
          row.isOpen = false;
          row.openTime = null;
          row.closeTime = null;
          changed = true;
        } else if (newOpen !== staffOpen || newClose !== staffClose) {
          row.openTime = this.minutesToTime(newOpen);
          row.closeTime = this.minutesToTime(newClose);
          changed = true;
        }
      }

      if (changed) {
        await repos.staffSchedule.save(rows);
        clipped.push({ id: staff.id, displayName: staff.displayName });
      }
    }

    return clipped;
  }

  /** Used by the provider team-mode computation. */
  async hasNonDeletedStaff(providerId: string): Promise<boolean> {
    const count = await this.staffRepo.count({ where: { providerId } });
    return count > 0;
  }
}
