import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Booking, BookingStatus, CancelledBy } from '../entities/booking.entity';
import { Provider } from '../entities/provider.entity';
import { getBerlinToday, getBerlinNowMinutes } from '../common/utils/berlin-time.util';
import { StaffService } from '../providers/staff.service';
import { StaffMailService } from '../providers/staff-mail.service';
import { NotificationsService } from '../notifications/notifications.service';

/** HAI-14: a team request that is not confirmed within this window expires. */
const TEAM_REQUEST_EXPIRY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AppointmentSchedulerService {
  private readonly logger = new Logger(AppointmentSchedulerService.name);

  constructor(
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(Provider)
    private readonly providerRepo: Repository<Provider>,
    private readonly staffService: StaffService,
    private readonly staffMailService: StaffMailService,
    private readonly notificationsService: NotificationsService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async autoStartConfirmedAppointments(): Promise<void> {
    try {
      const now = new Date();
      const todayDate = getBerlinToday(now);
      const nowMins = getBerlinNowMinutes(now);
      const currentHour = Math.floor(nowMins / 60).toString().padStart(2, '0');
      const currentMinute = (nowMins % 60).toString().padStart(2, '0');
      const currentTime = `${currentHour}:${currentMinute}`;

      const bookingsToStart = await this.bookingRepo
        .createQueryBuilder('booking')
        .where('booking.status = :status', { status: BookingStatus.CONFIRMED })
        .andWhere(
          '(booking.scheduledDate < :today OR (booking.scheduledDate = :today AND booking.scheduledTime <= :currentTime))',
          { today: todayDate, currentTime },
        )
        .getMany();

      if (bookingsToStart.length === 0) return;

      const ids = bookingsToStart.map((b) => b.id);
      this.logger.log(`Auto-starting ${ids.length} appointment(s)`);

      await this.bookingRepo
        .createQueryBuilder()
        .update(Booking)
        .set({ status: BookingStatus.IN_PROGRESS })
        .whereInIds(ids)
        .execute();

      this.logger.log(`Successfully auto-started appointments: ${ids.join(', ')}`);
    } catch (error) {
      this.logger.error('Error in autoStartConfirmedAppointments', error as any);
    }
  }

  @Cron('*/5 * * * *')
  async autoCancelOverduePendingAppointments(): Promise<void> {
    try {
      const now = new Date();
      const nowMs = now.getTime();

      // Classic rule: the provider did not confirm 30 minutes after the start.
      const thirtyMinutesAgo = new Date(nowMs - 30 * 60 * 1000);
      const graceDateStr = getBerlinToday(thirtyMinutesAgo);
      const graceMins = getBerlinNowMinutes(thirtyMinutesAgo);
      const graceHour = Math.floor(graceMins / 60).toString().padStart(2, '0');
      const graceMin = (graceMins % 60).toString().padStart(2, '0');
      const graceTime = `${graceHour}:${graceMin}`;

      // Team rule: the request expires at the earlier of creation + 24 h or the start.
      const todayDate = getBerlinToday(now);
      const nowMins = getBerlinNowMinutes(now);
      const currentHour = Math.floor(nowMins / 60).toString().padStart(2, '0');
      const currentMinute = (nowMins % 60).toString().padStart(2, '0');
      const currentTime = `${currentHour}:${currentMinute}`;

      const pending = await this.bookingRepo.find({
        where: { status: BookingStatus.PENDING },
      });
      if (pending.length === 0) return;

      // HAI-16 §B.9: `scheduledTime` is a Postgres `time` and comes back as `HH:MM:SS`;
      // normalise it to `HH:MM` before the string comparison (`'14:05:00' <= '14:05'` is
      // lexicographically false, so an un-normalised start would never be "passed").
      const toHhMm = (t: string | null) => (t ?? '').slice(0, 5);
      const startPassed = (booking: Booking, date: string, time: string) =>
        booking.scheduledDate < date ||
        (booking.scheduledDate === date && toHhMm(booking.scheduledTime) <= time);

      // Resolve team mode once per provider (spec 1.0.7 §0.1).
      const teamByProvider = new Map<string, boolean>();
      for (const providerId of new Set(pending.map((b) => b.providerId))) {
        const provider = await this.providerRepo.findOne({ where: { id: providerId } });
        teamByProvider.set(
          providerId,
          provider ? await this.staffService.isTeamModeProvider(provider) : false,
        );
      }

      let cancelled = 0;
      for (const booking of pending) {
        const isTeam = teamByProvider.get(booking.providerId) ?? false;
        let reason: string;

        if (isTeam) {
          // HAI-16 §B.7: the expiry clock starts when the booking last became PENDING
          // (a reschedule restarts it) and falls back to `createdAt` for older rows.
          const clockMs = new Date(booking.pendingSince ?? booking.createdAt).getTime();
          const expired =
            nowMs >= clockMs + TEAM_REQUEST_EXPIRY_MS ||
            startPassed(booking, todayDate, currentTime);
          if (!expired) continue;
          reason = 'Automatisch storniert: Terminanfrage abgelaufen';
        } else {
          if (!startPassed(booking, graceDateStr, graceTime)) continue;
          reason = 'Automatisch storniert: Anbieter hat nicht rechtzeitig bestätigt';
        }

        // HAI-15 Fix 1: only cancel the row while it is still PENDING. If the owner
        // accepted (or the booking otherwise moved on) between the read above and this
        // write, the update matches no row and we must not push an "expired" notice.
        const updateResult = await this.bookingRepo
          .createQueryBuilder()
          .update(Booking)
          .set({
            status: BookingStatus.CANCELLED,
            cancelledBy: CancelledBy.SYSTEM,
            cancellationReason: reason,
            cancelledAt: new Date(),
          })
          .where('id = :id', { id: booking.id })
          .andWhere('status = :status', { status: BookingStatus.PENDING })
          .execute();

        if (updateResult.affected !== 1) continue;
        cancelled++;

        if (isTeam) {
          try {
            await this.notificationsService.sendToUser({
              userId: booking.clientId,
              type: 'booking_expired',
              titleDe: 'Terminanfrage abgelaufen',
              titleEn: 'Booking request expired',
              bodyDe: `Deine Terminanfrage für den ${booking.scheduledDate} um ${booking.scheduledTime} ist abgelaufen.`,
              bodyEn: `Your booking request for ${booking.scheduledDate} at ${booking.scheduledTime} has expired.`,
              data: {
                screen: `/(client)/appointments/${booking.id}`,
                bookingId: booking.id,
              },
            });
          } catch (err) {
            this.logger.error(
              `Notification dispatch failed for expired booking ${booking.id}: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }

          // HAI-18 §5: a mailed booking that expires ends as CANCELLED → "Termin storniert"
          // to the person last e-mailed. The service no-ops for never-mailed bookings.
          await this.staffMailService.onBookingCancelled(booking.id);
        }
      }

      if (cancelled > 0) {
        this.logger.log(`Auto-cancelled ${cancelled} overdue pending booking(s)`);
      }
    } catch (error) {
      this.logger.error('Error in autoCancelOverduePendingAppointments', error as any);
    }
  }
}

