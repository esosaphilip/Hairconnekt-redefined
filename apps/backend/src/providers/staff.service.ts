import {
  Injectable, ForbiddenException, NotFoundException, BadRequestException, ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { Repository, In, Between, MoreThanOrEqual, IsNull, EntityManager } from 'typeorm';
import { Provider } from '../entities/provider.entity';
import { Service } from '../entities/service.entity';
import { Staff } from '../entities/staff.entity';
import { StaffSchedule } from '../entities/staff-schedule.entity';
import { TimeBlock } from '../entities/time-block.entity';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { AvailabilitySchedule } from '../entities/availability-schedule.entity';
import { User } from '../entities/user.entity';
import { isTeamFeatureEnabled } from '../common/utils/salon-team-mode.util';
import { getBerlinToday, getBerlinNowMinutes } from '../common/utils/berlin-time.util';
import { TEAM_PROVIDER_TYPES, staffHoursLockKey, providerDayLockKey } from './staff-constants';
import { PublicTeamMember, isPublicProviderStatus } from './public-provider';
import { StaffMailService } from './staff-mail.service';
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

/** One row of the admin panel's read-only team view (HAI-23 / spec §7). */
export interface AdminTeamMember {
  id: string;
  displayName: string;
  isOwner: boolean;
  isBookable: boolean;
  servicesCount: number;
  emailStatus: 'none' | 'active' | 'off';
  upcomingBookingCount: number;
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

/** One team member's availability state for a single day (spec 1.0.7 §2 rule 8). */
interface TeamPersonState {
  id: string;
  isOwner: boolean;
  isBookable: boolean;
  sortOrder: number;
  createdAt: Date;
  serviceIds: Set<string>;
  /** Effective window for the day = intersection of the person hours and the salon hours. */
  openMin: number | null;
  closeMin: number | null;
  blockedAllDay: boolean;
  /** Ranges the person is not free in, in minutes from midnight. */
  occupied: Array<{ start: number; end: number }>;
  bookedCount: number;
  bookedMinutes: number;
}

/** Everything the engine needs for one provider + one day. */
interface TeamDayContext {
  salonOpen: boolean;
  bufferMin: number;
  requestDurationMin: number;
  people: TeamPersonState[];
}

/** A slot as returned by the public endpoint. */
export interface TeamSlot {
  time: string;
  startTime: string;
  available: boolean;
  isAvailable: boolean;
}

/** A staff member's current (or next, within 30 days) absence (spec 1.0.7 §3.4, Fix 6). */
export interface StaffAbsenceInfo {
  startDate: string;
  endDate: string;
}

/** A public team member row (spec 1.0.7 §2 rule 8 / §3.4). */
export interface PublicStaffListItem {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  workingDaysLabel: string;
  absence: StaffAbsenceInfo | null;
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
    private readonly staffMailService: StaffMailService,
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
    const result = await this.inStaffHoursTransaction(provider.id, async (repos) => {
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

      return {
        item: await this.getStaffItem(provider.id, saved.id, repos),
        // HAI-18 §5: the info mail goes out once when an e-mail + consent is first saved.
        infoMail: saved.email
          ? { staffId: saved.id, to: saved.email, displayName: saved.displayName }
          : null,
      };
    });

    if (result.infoMail) {
      await this.staffMailService.sendInfoMail({ providerId: provider.id, ...result.infoMail });
    }

    return result.item;
  }

  async updateStaff(
    userId: string,
    staffId: string,
    dto: UpdateStaffDto,
  ): Promise<Record<string, unknown>> {
    const provider = await this.getProviderForUser(userId);
    this.assertFeatureEnabled(provider);

    // Fix HAI-9 #9: validation and every write share one locked transaction.
    const result = await this.inStaffHoursTransaction(provider.id, async (repos) => {
      const staff = await this.findStaffOrFail(provider.id, staffId, repos);
      // HAI-18 §5: the info mail goes out on the first save of an e-mail + consent and on
      // an explicit re-confirmation, but never on a plain edit.
      let sendInfo = false;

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
            sendInfo = true;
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
          sendInfo = true;
        }
      }
      if (services !== undefined) {
        staff.services = services;
      }

      await repos.staff.save(staff);

      if (dto.schedule !== undefined) {
        await this.saveStaffSchedule(staff.id, dto.schedule, repos);
      }

      return {
        item: await this.getStaffItem(provider.id, staff.id, repos),
        infoMail:
          sendInfo && staff.email
            ? { staffId: staff.id, to: staff.email, displayName: staff.displayName }
            : null,
      };
    });

    if (result.infoMail) {
      await this.staffMailService.sendInfoMail({ providerId: provider.id, ...result.infoMail });
    }

    return result.item;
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

    // Fix HAI-12 #3: an absence may span at most 90 calendar days (inclusive).
    const spanDays = Math.round(
      (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000,
    );
    if (spanDays > 89) {
      throw new BadRequestException('Eine Abwesenheit darf höchstens 90 Tage umfassen.');
    }

    // Fix HAI-12 #3: take the same provider-day advisory lock the booking create uses, for
    // every day in the range (ascending, to keep a stable order), then insert and query the
    // conflicts inside one transaction. A booking and an absence for the same day therefore
    // can no longer race into a silent booking on an absence day.
    return this.staffRepo.manager.transaction(async (manager) => {
      const txRepos = this.reposFor(manager);
      for (let date = startDate; date <= endDate; date = this.addDays(date, 1)) {
        // HAI-13 Fix 2: the SAME key the booking create takes (one shared builder).
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1::text))', [
          providerDayLockKey(provider.id, date),
        ]);
      }

      const block = txRepos.timeBlock.create({
        providerId: provider.id,
        staffId: staff.id,
        startDate,
        endDate,
        isAllDay: true,
        reason: dto.reason,
      });
      const saved = await txRepos.timeBlock.save(block);

      const conflicts = await this.findStaffBookingsInRange(staff.id, startDate, endDate, txRepos);

      return {
        id: saved.id,
        staffId: saved.staffId,
        startDate: saved.startDate,
        endDate: saved.endDate,
        isAllDay: saved.isAllDay,
        reason: saved.reason,
        conflicts: conflicts.map((b) => this.serializeBookingSummary(b)),
      };
    });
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
   * HAI-23 / spec §7: the admin panel's read-only team view for one provider.
   * `teamMode` reuses the ONE team-mode rule (`isTeamModeProvider`); `team` lists
   * every non-deleted staff row (owner first, then `sortOrder`, then name) with a
   * 3-state `emailStatus` — never the address, consent or opt-out data.
   */
  async getAdminTeam(providerId: string): Promise<{
    teamMode: boolean;
    team: AdminTeamMember[];
  }> {
    const provider = await this.providerRepo.findOne({ where: { id: providerId } });
    if (!provider) return { teamMode: false, team: [] };

    const repos = this.reposFor();
    const teamMode = await this.isTeamModeProvider(provider, repos);

    const staffList = await repos.staff.find({
      where: { providerId },
      relations: ['services'],
    });

    const today = getBerlinToday();
    const sorted = [...staffList].sort(
      (a, b) =>
        Number(b.isOwner) - Number(a.isOwner) ||
        a.sortOrder - b.sortOrder ||
        a.displayName.localeCompare(b.displayName),
    );

    const team = await Promise.all(
      sorted.map(async (staff) => ({
        id: staff.id,
        displayName: staff.displayName,
        isOwner: staff.isOwner,
        isBookable: staff.isBookable,
        servicesCount: (staff.services ?? []).length,
        emailStatus: this.emailStatus(staff),
        upcomingBookingCount: await this.countFutureStaffBookings(staff.id, today, repos),
      })),
    );

    return { teamMode, team };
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

  // ── availability engine (spec 1.0.7 §1.4 / §2 rule 8) ─────────────────────
  // One engine shared by the public slot endpoint (ProvidersService) and booking
  // create (BookingsService): pure grid/overlap maths plus a single day loader,
  // so both agree on who is free when.

  /** Team mode = feature switch on for this provider AND salon/barber AND ≥1 staff row. */
  async isTeamModeProvider(provider: Provider, repos?: StaffRepos): Promise<boolean> {
    if (!isTeamFeatureEnabled(provider.id)) return false;
    if (!TEAM_PROVIDER_TYPES.includes(provider.providerType)) return false;
    const repo = repos ? repos.staff : this.staffRepo;
    const count = await repo.count({ where: { providerId: provider.id } });
    return count > 0;
  }

  /** Splits + validates the `serviceIds` query param (comma-separated UUIDs). */
  parseServiceIdsParam(value?: string | null): string[] | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const parts = value
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p !== '');
    if (parts.length === 0) return undefined;
    for (const part of parts) {
      if (!isUUID(part)) {
        throw new BadRequestException('serviceIds muss gültige UUIDs enthalten.');
      }
    }
    // Fix HAI-12 #7: ids are normalised to lower case so either spelling selects the same row.
    return parts.map((part) => part.toLowerCase());
  }

  /** Validates the optional `staffId` query param; unknown/blank → undefined. */
  parseStaffIdParam(value?: string | null): string | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    if (!isUUID(value)) {
      throw new BadRequestException('staffId muss eine gültige UUID sein.');
    }
    // Fix HAI-12 #7: ids are normalised to lower case so either spelling selects the same row.
    return value.toLowerCase();
  }

  private addDays(dateStr: string, days: number): string {
    const d = new Date(`${dateStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  private sumBookingDuration(booking: Booking): number {
    const total = (booking.services ?? []).reduce(
      (sum, s) => sum + (Number(s.durationMin) || 0),
      0,
    );
    return Math.max(total, 30);
  }

  /**
   * Loads every team member + their hours, blocks and active bookings for one day.
   * `staffId`-less bookings are attributed to the owner entry if the provider has
   * one (spec: the owner is the default person), otherwise to every candidate.
   * HAI-14: `excludeBookingId` drops one booking from the picture, so accept/reassign/
   * reschedule can ask "is this person free when the booking itself is ignored".
   */
  private async loadTeamDayContext(
    provider: Provider,
    dateStr: string,
    serviceIds: string[] | undefined,
    repos: StaffRepos,
    excludeBookingId?: string,
  ): Promise<TeamDayContext> {
    const dayOfWeek = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
    const bufferMin = provider.bufferMinutes ?? 0;

    let requestDurationMin = 30;
    if (serviceIds && serviceIds.length) {
      const services = await repos.service.find({
        where: { id: In(serviceIds), providerId: provider.id },
      });
      requestDurationMin = Math.max(
        services.reduce((sum, s) => sum + (Number(s.durationMin) || 0), 0),
        30,
      );
    }

    const salonRow = await repos.availability.findOne({
      where: { providerId: provider.id, dayOfWeek },
    });
    const salonOpenMin = this.toMinutes(salonRow?.openTime ?? null);
    const salonCloseMin = this.toMinutes(salonRow?.closeTime ?? null);
    const salonOpen =
      !!salonRow?.isOpen && salonOpenMin !== null && salonCloseMin !== null;

    const staffList = await repos.staff.find({
      where: { providerId: provider.id },
      relations: ['services'],
    });
    const staffIds = staffList.map((s) => s.id);

    const scheduleRows = staffIds.length
      ? await repos.staffSchedule.find({ where: { staffId: In(staffIds), dayOfWeek } })
      : [];
    const scheduleByStaff = new Map<string, StaffSchedule>();
    for (const row of scheduleRows) scheduleByStaff.set(row.staffId, row);

    const blocks = await repos.timeBlock
      .createQueryBuilder('block')
      .where('block.providerId = :providerId', { providerId: provider.id })
      .andWhere('block.startDate <= :date', { date: dateStr })
      .andWhere('block.endDate >= :date', { date: dateStr })
      .getMany();
    const providerBlocks = blocks.filter((b) => b.staffId == null);
    const providerWideAllDay = providerBlocks.some((b) => b.isAllDay);
    const blocksByStaff = new Map<string, TimeBlock[]>();
    for (const block of blocks) {
      if (block.staffId == null) continue;
      const arr = blocksByStaff.get(block.staffId) ?? [];
      arr.push(block);
      blocksByStaff.set(block.staffId, arr);
    }

    const activeStatuses = [
      BookingStatus.PENDING,
      BookingStatus.CONFIRMED,
      BookingStatus.IN_PROGRESS,
    ];
    const bookingsQuery = repos.booking
      .createQueryBuilder('booking')
      .leftJoinAndSelect('booking.services', 'service')
      .select([
        'booking.id',
        'booking.status',
        'booking.scheduledTime',
        'booking.staffId',
        'service.durationMin',
      ])
      .where('booking.providerId = :providerId', { providerId: provider.id })
      .andWhere('booking.scheduledDate = :date', { date: dateStr })
      .andWhere('booking.status IN (:...statuses)', { statuses: activeStatuses });
    if (excludeBookingId) {
      bookingsQuery.andWhere('booking.id != :excludeBookingId', { excludeBookingId });
    }
    const bookings = await bookingsQuery.getMany();

    const ownerId = staffList.find((s) => s.isOwner)?.id ?? null;

    const people: TeamPersonState[] = staffList.map((staff) => {
      const schedule = scheduleByStaff.get(staff.id);
      const personOpen = schedule?.isOpen ? this.toMinutes(schedule.openTime) : null;
      const personClose = schedule?.isOpen ? this.toMinutes(schedule.closeTime) : null;

      let openMin: number | null = null;
      let closeMin: number | null = null;
      if (salonOpen && personOpen !== null && personClose !== null) {
        const o = Math.max(personOpen, salonOpenMin ?? 0);
        const c = Math.min(personClose, salonCloseMin ?? 0);
        if (o < c) {
          openMin = o;
          closeMin = c;
        }
      }

      const ownBlocks = blocksByStaff.get(staff.id) ?? [];
      const blockedAllDay = providerWideAllDay || ownBlocks.some((b) => b.isAllDay);

      const occupied: Array<{ start: number; end: number }> = [];
      for (const block of providerBlocks) {
        if (!block.isAllDay && block.startTime && block.endTime) {
          occupied.push({
            start: this.toMinutes(block.startTime) as number,
            end: this.toMinutes(block.endTime) as number,
          });
        }
      }
      for (const block of ownBlocks) {
        if (!block.isAllDay && block.startTime && block.endTime) {
          occupied.push({
            start: this.toMinutes(block.startTime) as number,
            end: this.toMinutes(block.endTime) as number,
          });
        }
      }

      let bookedCount = 0;
      let bookedMinutes = 0;
      for (const booking of bookings) {
        if (!booking.scheduledTime) continue;
        const applies =
          booking.staffId === staff.id ||
          (booking.staffId == null && (ownerId === null || ownerId === staff.id));
        if (!applies) continue;

        const start = this.toMinutes(booking.scheduledTime) as number;
        const duration = this.sumBookingDuration(booking);
        occupied.push({ start, end: start + duration + bufferMin });
        if (
          booking.status === BookingStatus.PENDING ||
          booking.status === BookingStatus.CONFIRMED
        ) {
          bookedCount += 1;
          bookedMinutes += duration;
        }
      }

      return {
        id: staff.id,
        isOwner: staff.isOwner,
        isBookable: staff.isBookable,
        sortOrder: staff.sortOrder,
        createdAt: staff.createdAt,
        serviceIds: new Set((staff.services ?? []).map((s) => s.id)),
        openMin,
        closeMin,
        blockedAllDay,
        occupied,
        bookedCount,
        bookedMinutes,
      };
    });

    return { salonOpen, bufferMin, requestDurationMin, people };
  }

  private selectCandidates(
    people: TeamPersonState[],
    serviceIds: string[] | undefined,
    staffId: string | undefined,
  ): TeamPersonState[] {
    // Fix HAI-12 #2: eligibility always applies first. A `staffId` must not bypass the
    // bookable/offers-all-services filter — it only narrows an already-eligible set.
    const eligible =
      serviceIds && serviceIds.length
        ? people.filter((p) => p.isBookable && serviceIds.every((id) => p.serviceIds.has(id)))
        : people.filter((p) => p.isBookable);
    if (staffId) {
      return eligible.filter((p) => p.id === staffId);
    }
    return eligible;
  }

  /** The 30-min grid inside a person's effective window; empty when the person is closed/off. */
  private personGrid(person: TeamPersonState): number[] {
    if (person.openMin === null || person.closeMin === null || person.blockedAllDay) return [];
    const out: number[] = [];
    for (let m = person.openMin; m < person.closeMin; m += 30) out.push(m);
    return out;
  }

  /**
   * True when the person can start a `durationMin` appointment at minute `m`.
   * Fix 3 (HAI-11): the new appointment occupies `[m, m + durationMin + bufferMin)` —
   * its own buffer counts, exactly like the classic provider-wide conflict check.
   */
  private personFreeAt(
    person: TeamPersonState,
    m: number,
    durationMin: number,
    bufferMin: number,
  ): boolean {
    if (person.openMin === null || person.closeMin === null) return false;
    if (person.blockedAllDay) return false;
    // Fix HAI-12 #1: a start before the person's shift is never free (their window is
    // the intersection of person and salon hours, so `openMin` is the shift start).
    if (m < person.openMin) return false;
    if (m + durationMin + bufferMin > person.closeMin) return false;
    return !person.occupied.some((range) =>
      this.intervalsOverlap(m, m + durationMin + bufferMin, range.start, range.end),
    );
  }

  private intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
    return aStart < bEnd && bStart < aEnd;
  }

  private async computeTeamDay(
    provider: Provider,
    dateStr: string,
    opts: { serviceIds?: string[]; staffId?: string },
    isToday: boolean,
    nowMinutes: number,
    repos: StaffRepos,
  ): Promise<{ slots: TeamSlot[]; availableMinutes: number[]; hasEligible: boolean }> {
    const ctx = await this.loadTeamDayContext(provider, dateStr, opts.serviceIds, repos);
    const candidates = this.selectCandidates(ctx.people, opts.serviceIds, opts.staffId);

    const gridMinutes = new Set<number>();
    for (const person of candidates) {
      for (const m of this.personGrid(person)) gridMinutes.add(m);
    }
    const sorted = Array.from(gridMinutes).sort((a, b) => a - b);

    const availableMinutes: number[] = [];
    const slots: TeamSlot[] = sorted.map((m) => {
      const available =
        !(isToday && m < nowMinutes) &&
        candidates.some((p) => this.personFreeAt(p, m, ctx.requestDurationMin, ctx.bufferMin));
      if (available) availableMinutes.push(m);
      const time = this.minutesToTime(m);
      return { time, startTime: time, available, isAvailable: available };
    });

    return { slots, availableMinutes, hasEligible: candidates.length > 0 };
  }

  /**
   * Public slot list for a team-mode provider: the union over candidates (or one
   * person when `staffId` is given). Adds `nextAvailableDate` when the requested
   * day has no free start and a later day does.
   */
  async getTeamSlots(
    provider: Provider,
    dateStr: string,
    opts: { serviceIds?: string[]; staffId?: string },
  ): Promise<{ slots: TeamSlot[]; nextAvailableDate?: string }> {
    const repos = this.reposFor();
    const todayBerlin = getBerlinToday();
    const isToday = dateStr === todayBerlin;
    const nowMinutes = isToday ? getBerlinNowMinutes() : -1;

    const day = await this.computeTeamDay(provider, dateStr, opts, isToday, nowMinutes, repos);
    if (day.availableMinutes.length > 0) {
      return { slots: day.slots };
    }

    // Fix HAI-12 #5: the next-date search can only help a new client that sent a new
    // param (old apps discard the result) AND when at least one eligible candidate exists
    // (with none, no later day can ever be free either — date-independent).
    const wantsTeam = !!(opts.serviceIds && opts.serviceIds.length) || !!opts.staffId;
    if (!wantsTeam || !day.hasEligible) {
      return { slots: day.slots };
    }

    // Fix 4 (HAI-11): search a 30-day horizon (was 14) for the next day with a free start.
    for (let i = 1; i <= 30; i++) {
      const next = this.addDays(dateStr, i);
      const future = await this.computeTeamDay(provider, next, opts, false, -1, repos);
      if (future.availableMinutes.length > 0) {
        return { slots: day.slots, nextAvailableDate: next };
      }
    }

    return { slots: day.slots };
  }

  /**
   * Next free starts used for the 409 `alternatives`: free starts after the requested
   * time on the same day first, then the following days, until three are found or a
   * 14-day horizon is searched (Fix 5, HAI-11). `opts` keeps the same person when a
   * `staffId` was given, or any candidate for "Keine Präferenz".
   */
  private async buildAlternatives(
    provider: Provider,
    dateStr: string,
    opts: { serviceIds?: string[]; staffId?: string },
    afterMinute: number,
    repos: StaffRepos,
  ): Promise<Array<{ date: string; time: string }>> {
    const out: Array<{ date: string; time: string }> = [];

    const day = await this.computeTeamDay(provider, dateStr, opts, false, -1, repos);
    // Fix HAI-12 #5: with no eligible candidate at all no later day can be free either.
    if (!day.hasEligible) return out;
    for (const m of day.availableMinutes) {
      if (m <= afterMinute) continue;
      out.push({ date: dateStr, time: this.minutesToTime(m) });
      if (out.length >= 3) return out;
    }

    for (let i = 1; i <= 14; i++) {
      const next = this.addDays(dateStr, i);
      const future = await this.computeTeamDay(provider, next, opts, false, -1, repos);
      for (const m of future.availableMinutes) {
        out.push({ date: next, time: this.minutesToTime(m) });
        if (out.length >= 3) return out;
      }
    }

    return out;
  }

  /**
   * Fix HAI-12 #4: alternatives for a slot the DB unique index rejected while the engine
   * still considered it free (e.g. a COMPLETED row at the same slot). Runs on the injected
   * repositories — i.e. outside the aborted create transaction. Returns `null` for classic
   * providers, so the caller omits `alternatives` entirely.
   */
  async alternativesForTakenSlot(
    providerId: string,
    scheduledDate: string,
    serviceIds: string[] | undefined,
    staffId: string | undefined,
    afterMinute: number,
  ): Promise<Array<{ date: string; time: string }> | null> {
    const provider = await this.providerRepo.findOne({ where: { id: providerId } });
    if (!provider || !(await this.isTeamModeProvider(provider))) return null;
    return this.buildAlternatives(
      provider,
      scheduledDate,
      { serviceIds, staffId },
      afterMinute,
      this.reposFor(),
    );
  }

  /**
   * Booking-create side of the engine. Runs inside the caller's provider-day lock.
   * Classic providers return `teamMode:false` (the caller keeps its own conflict check).
   * Team providers get a validated explicit person or an auto-picked one (fewest
   * bookings → fewest booked minutes → owner last → sortOrder → createdAt), or a
   * 409 `SLOT_TAKEN` with up to three `alternatives`.
   */
  async resolveStaffForBooking(
    manager: EntityManager,
    providerId: string,
    scheduledDate: string,
    scheduledTime: string,
    serviceIds: string[],
    requestDurationMin: number,
    bufferMin: number,
    requestedStaffId: string | null,
  ): Promise<{ teamMode: boolean; staffId: string | null; requestedStaffId: string | null }> {
    const repos = this.reposFor(manager);
    const provider = await manager.getRepository(Provider).findOne({ where: { id: providerId } });
    if (!provider || !(await this.isTeamModeProvider(provider, repos))) {
      return { teamMode: false, staffId: null, requestedStaffId: null };
    }

    const startMinutes = this.toMinutes(scheduledTime) as number;
    const ctx = await this.loadTeamDayContext(provider, scheduledDate, serviceIds, repos);
    const requested = requestedStaffId && requestedStaffId.trim() !== '' ? requestedStaffId : null;

    if (requested) {
      const person = ctx.people.find((p) => p.id === requested);
      const valid =
        !!person &&
        person.isBookable &&
        serviceIds.every((id) => person.serviceIds.has(id));
      if (!valid) {
        throw new BadRequestException('Dieses Teammitglied ist für diesen Termin nicht verfügbar.');
      }
      if (!this.personFreeAt(person, startMinutes, requestDurationMin, bufferMin)) {
        throw new ConflictException({
          message:
            'Dieser Zeitslot überschneidet sich mit einer bestehenden Buchung. Bitte wähle eine andere Zeit.',
          errorCode: 'SLOT_TAKEN',
          alternatives: await this.buildAlternatives(
            provider,
            scheduledDate,
            { serviceIds, staffId: requested },
            startMinutes,
            repos,
          ),
        });
      }
      return { teamMode: true, staffId: requested, requestedStaffId: requested };
    }

    const candidates = ctx.people
      .filter(
        (p) => p.isBookable && serviceIds.every((id) => p.serviceIds.has(id)),
      )
      .filter((p) => this.personFreeAt(p, startMinutes, requestDurationMin, bufferMin));
    candidates.sort(
      (a, b) =>
        a.bookedCount - b.bookedCount ||
        a.bookedMinutes - b.bookedMinutes ||
        Number(a.isOwner) - Number(b.isOwner) ||
        a.sortOrder - b.sortOrder ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    );

    if (candidates.length === 0) {
      throw new ConflictException({
        message:
          'Dieser Zeitslot überschneidet sich mit einer bestehenden Buchung. Bitte wähle eine andere Zeit.',
        errorCode: 'SLOT_TAKEN',
        alternatives: await this.buildAlternatives(
          provider,
          scheduledDate,
          { serviceIds },
          startMinutes,
          repos,
        ),
      });
    }

    return { teamMode: true, staffId: candidates[0].id, requestedStaffId: null };
  }

  /**
   * HAI-14: the ONE "is person X free for booking B at date/time T (excluding B)" rule,
   * shared by accept, reassign and staff-aware reschedule so all three agree. Reads through
   * the caller's manager (the route's own transaction/lock) when one is given.
   */
  async isStaffFreeForBooking(
    providerId: string,
    scheduledDate: string,
    scheduledTime: string,
    serviceIds: string[],
    requestDurationMin: number,
    bufferMin: number,
    staffId: string,
    excludeBookingId: string,
    manager?: EntityManager,
  ): Promise<{ teamMode: boolean; eligible: boolean; free: boolean }> {
    const repos = this.reposFor(manager);
    const provider = manager
      ? await manager.getRepository(Provider).findOne({ where: { id: providerId } })
      : await this.providerRepo.findOne({ where: { id: providerId } });
    if (!provider || !(await this.isTeamModeProvider(provider, repos))) {
      return { teamMode: false, eligible: false, free: false };
    }

    const ctx = await this.loadTeamDayContext(
      provider,
      scheduledDate,
      serviceIds,
      repos,
      excludeBookingId,
    );
    const person = ctx.people.find((p) => p.id === staffId);
    const eligible =
      !!person && person.isBookable && serviceIds.every((id) => person.serviceIds.has(id));
    const free =
      eligible &&
      this.personFreeAt(
        person as TeamPersonState,
        this.toMinutes(scheduledTime) as number,
        requestDurationMin,
        bufferMin,
      );
    return { teamMode: true, eligible, free };
  }

  /**
   * HAI-14: auto-pick (spec 1.0.7 §2 rule 3 — fewest bookings → fewest booked minutes →
   * owner last → sortOrder → createdAt) among the people free for an EXISTING booking,
   * ignoring that booking. `staffId: null` when nobody is free.
   */
  async pickFreeStaffForBooking(
    providerId: string,
    scheduledDate: string,
    scheduledTime: string,
    serviceIds: string[],
    requestDurationMin: number,
    bufferMin: number,
    excludeBookingId: string,
    manager?: EntityManager,
  ): Promise<{ teamMode: boolean; staffId: string | null }> {
    const repos = this.reposFor(manager);
    const provider = manager
      ? await manager.getRepository(Provider).findOne({ where: { id: providerId } })
      : await this.providerRepo.findOne({ where: { id: providerId } });
    if (!provider || !(await this.isTeamModeProvider(provider, repos))) {
      return { teamMode: false, staffId: null };
    }

    const startMinutes = this.toMinutes(scheduledTime) as number;
    const ctx = await this.loadTeamDayContext(
      provider,
      scheduledDate,
      serviceIds,
      repos,
      excludeBookingId,
    );
    const candidates = ctx.people
      .filter((p) => p.isBookable && serviceIds.every((id) => p.serviceIds.has(id)))
      .filter((p) => this.personFreeAt(p, startMinutes, requestDurationMin, bufferMin));
    candidates.sort(
      (a, b) =>
        a.bookedCount - b.bookedCount ||
        a.bookedMinutes - b.bookedMinutes ||
        Number(a.isOwner) - Number(b.isOwner) ||
        a.sortOrder - b.sortOrder ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    );

    return { teamMode: true, staffId: candidates.length ? candidates[0].id : null };
  }

  /** HAI-14: the display name used by the "Dein Termin ist jetzt bei {Name}." push. */
  async getStaffDisplayName(staffId: string): Promise<string | null> {
    const staff = await this.staffRepo.findOne({ where: { id: staffId } });
    return staff?.displayName ?? null;
  }

  private workingDaysLabel(days: number[]): string {
    const names = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
    return Array.from(new Set(days))
      .sort((a, b) => a - b)
      .map((d) => names[d])
      .filter((n) => !!n)
      .join(', ');
  }

  /**
   * Fix 6 (HAI-11): the person's current absence, or the next one starting within the
   * next 30 days (earliest first) — `null` when neither exists. Absences are all-day
   * `time_blocks` rows carrying a `staffId` (spec 1.0.7 §1.4).
   */
  private async absencesByStaff(
    providerId: string,
    staffIds: string[],
    repos: StaffRepos,
  ): Promise<Map<string, StaffAbsenceInfo>> {
    const map = new Map<string, StaffAbsenceInfo>();
    if (staffIds.length === 0) return map;

    const today = getBerlinToday();
    const horizon = this.addDays(today, 30);
    const rows = await repos.timeBlock
      .createQueryBuilder('block')
      .where('block.providerId = :providerId', { providerId })
      .andWhere('block.staffId IN (:...staffIds)', { staffIds })
      .andWhere('block.isAllDay = true')
      .andWhere('block.endDate >= :today', { today })
      .andWhere('block.startDate <= :horizon', { horizon })
      .orderBy('block.startDate', 'ASC')
      .getMany();

    for (const block of rows) {
      const staffId = block.staffId as string;
      if (!map.has(staffId)) {
        map.set(staffId, { startDate: block.startDate, endDate: block.endDate });
      }
    }
    return map;
  }

  /** Public team list for the client app (spec 1.0.7 §3.4). Empty in classic mode. */
  async listPublicStaff(
    providerId: string,
    serviceIds?: string[],
  ): Promise<PublicStaffListItem[]> {
    const provider = await this.providerRepo.findOne({ where: { id: providerId } });
    // Fix 7 (HAI-11): the same public-status rule as the public profile — a
    // pending/suspended/deleted provider is not visible, so its team list is a 404.
    if (!provider || !isPublicProviderStatus(provider.status)) {
      throw new NotFoundException('Anbieter nicht gefunden.');
    }

    const repos = this.reposFor();
    if (!(await this.isTeamModeProvider(provider, repos))) return [];

    let staffList = await repos.staff.find({
      where: { providerId, isBookable: true },
      relations: ['services'],
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });
    if (serviceIds && serviceIds.length) {
      staffList = staffList.filter((s) =>
        serviceIds.every((id) => (s.services ?? []).some((sv) => sv.id === id)),
      );
    }

    const ids = staffList.map((s) => s.id);
    const scheduleRows = ids.length
      ? await repos.staffSchedule.find({ where: { staffId: In(ids), isOpen: true } })
      : [];
    const daysByStaff = new Map<string, number[]>();
    for (const row of scheduleRows) {
      const arr = daysByStaff.get(row.staffId) ?? [];
      arr.push(row.dayOfWeek);
      daysByStaff.set(row.staffId, arr);
    }

    const absences = await this.absencesByStaff(provider.id, ids, repos);

    return staffList.map((s) => ({
      id: s.id,
      displayName: s.displayName,
      avatarUrl: s.avatarUrl ?? null,
      workingDaysLabel: this.workingDaysLabel(daysByStaff.get(s.id) ?? []),
      absence: absences.get(s.id) ?? null,
    }));
  }

  /** Public team block for the provider profile (spec 1.0.7 §2 rule 8). */
  async getTeamForProfile(
    provider: Provider,
  ): Promise<{ teamMode: boolean; team: PublicTeamMember[] }> {
    const repos = this.reposFor();
    if (!(await this.isTeamModeProvider(provider, repos))) {
      return { teamMode: false, team: [] };
    }

    const staffList = await repos.staff.find({
      where: { providerId: provider.id, isBookable: true },
      relations: ['services'],
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });

    const absences = await this.absencesByStaff(
      provider.id,
      staffList.map((s) => s.id),
      repos,
    );

    return {
      teamMode: true,
      team: staffList.map((s) => ({
        id: s.id,
        displayName: s.displayName,
        avatarUrl: s.avatarUrl ?? null,
        serviceNames: (s.services ?? []).map((sv) => sv.name),
        absence: absences.get(s.id) ?? null,
      })),
    };
  }
}
