import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createHmac, timingSafeEqual } from 'crypto';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Provider } from '../entities/provider.entity';
import { Staff } from '../entities/staff.entity';
import { User } from '../entities/user.entity';
import { isTeamFeatureEnabled } from '../common/utils/salon-team-mode.util';
import { berlinWallClockToUtcMs } from '../common/utils/berlin-time.util';
import { TEAM_PROVIDER_TYPES } from './staff-constants';
import { sendEmail, SendEmailAttachment } from '../common/email/mailer';

const ICS_DOMAIN_FALLBACK = 'hairconnekt.de';
/** HAI-19 Fix 6: production default — never a localhost link in a real mail. */
const PUBLIC_API_BASE_URL_FALLBACK = 'https://api.hairconnekt.de';
const PRIVACY_URL_FALLBACK = 'https://hairconnekt.de/datenschutz';
/** HAI-19 Fix 5: `.ics` SEQUENCE = whole seconds since this instant at build time. */
const ICS_SEQUENCE_EPOCH_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

/** HAI-19 Fix 1: the `<staffId>` half of an unsubscribe token must look like a uuid. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The four booking-related team mails plus the one-off info mail (spec 1.0.7 §5). */
type StaffMailKind = 'new' | 'moved' | 'reassigned' | 'cancelled';

/** One slot as the person was told about it. */
interface MailSlot {
  date: string;
  time: string;
}

export interface BuildIcsEventOptions {
  bookingId: string;
  /** HAI-19 Fix 5: one calendar entry per person — `${bookingId}-${staffId}`. */
  staffId: string;
  domain: string;
  sequence: number;
  method: 'REQUEST' | 'CANCEL';
  summary: string;
  location: string;
  description?: string;
  startUtcMs: number;
  endUtcMs: number;
  stampUtcMs: number;
}

/** RFC 5545 text escaping: backslash first, then `;`, `,` and newlines. */
const escapeIcsText = (value: string): string =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');

/** `YYYYMMDDTHHMMSSZ` in UTC. */
const formatUtcStamp = (utcMs: number): string => {
  const d = new Date(utcMs);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
};

/** Folds one logical line at 75 octets; continuation lines start with a single space. */
const foldIcsLine = (line: string): string => {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (currentBytes + chBytes > limit) {
      parts.push(current);
      current = ' ';
      currentBytes = 1;
      limit = 75;
    }
    current += ch;
    currentBytes += chBytes;
  }
  parts.push(current);
  return parts.join('\r\n');
};

/**
 * HAI-18 §6 rule 2: builds a CRLF `.ics` calendar entry (REQUEST for a new/moved
 * appointment, CANCEL for a cancelled or reassigned-away one). Times are already
 * DST-correct UTC instants; callers pass `berlinWallClockToUtcMs(...)` of the slot.
 */
export function buildIcsEvent(opts: BuildIcsEventOptions): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//HairConnekt//Salon Team//DE',
    `METHOD:${opts.method}`,
    'BEGIN:VEVENT',
    `UID:${opts.bookingId}-${opts.staffId}@${opts.domain}`,
    `DTSTAMP:${formatUtcStamp(opts.stampUtcMs)}`,
    `DTSTART:${formatUtcStamp(opts.startUtcMs)}`,
    `DTEND:${formatUtcStamp(opts.endUtcMs)}`,
    `SEQUENCE:${opts.sequence}`,
    `SUMMARY:${escapeIcsText(opts.summary)}`,
    `LOCATION:${escapeIcsText(opts.location)}`,
  ];
  if (opts.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(opts.description)}`);
  }
  if (opts.method === 'CANCEL') {
    lines.push('STATUS:CANCELLED');
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

/**
 * HAI-19 Fix 1: the stable unsubscribe token is `<staffId>.<sig>`. `sig` is the base64url
 * HMAC-SHA256 of `staff-unsubscribe|<staffId>|<consentMs>` under `JWT_ACCESS_SECRET`, so the
 * same person keeps the same link until their consent timestamp changes — nothing is rotated.
 */
const unsubscribeSignature = (staffId: string, consentMs: number): string =>
  createHmac('sha256', process.env.JWT_ACCESS_SECRET ?? '')
    .update(`staff-unsubscribe|${staffId}|${consentMs}`)
    .digest('base64url');

export function buildUnsubscribeToken(staffId: string, consentAt: Date): string {
  return `${staffId}.${unsubscribeSignature(staffId, consentAt.getTime())}`;
}

const GERMAN_WEEKDAYS_SHORT = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'];
const GERMAN_WEEKDAYS_LONG = [
  'Sonntag',
  'Montag',
  'Dienstag',
  'Mittwoch',
  'Donnerstag',
  'Freitag',
  'Samstag',
];
const GERMAN_MONTHS_LONG = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
];

/**
 * HAI-19 Fix 3: a Berlin calendar date in German. `iso` is a plain `YYYY-MM-DD` (the
 * booking's `scheduledDate`), so the weekday is read straight off the date — no TZ shift.
 * Short: `Fr., 18.12.` — long: `Freitag, 18. Dezember`.
 */
export function formatGermanDate(iso: string, style: 'short' | 'long'): string {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (style === 'short') {
    return `${GERMAN_WEEKDAYS_SHORT[weekday]}, ${String(day).padStart(2, '0')}.${String(
      month,
    ).padStart(2, '0')}.`;
  }
  return `${GERMAN_WEEKDAYS_LONG[weekday]}, ${day}. ${GERMAN_MONTHS_LONG[month - 1]}`;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const HEADING: Record<StaffMailKind, string> = {
  new: 'Neuer Termin',
  moved: 'Termin verschoben',
  reassigned: 'Termin neu zugeteilt',
  cancelled: 'Termin storniert',
};

/**
 * HAI-18 Step 2: the team e-mails of a salon/barbershop (spec 1.0.7 §5/§6).
 *
 * Called AFTER a booking transaction has committed, one method per event. The decision
 * reads the fresh booking plus the `staffEmailed*` state-sync record, so a booking is
 * never mailed inside the write that changed it. Every send is fire-and-forget: a mail
 * failure is logged and never fails the booking action (spec §6 rule 5).
 */
@Injectable()
export class StaffMailService {
  private readonly logger = new Logger(StaffMailService.name);

  constructor(
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(Provider)
    private readonly providerRepo: Repository<Provider>,
    @InjectRepository(Staff)
    private readonly staffRepo: Repository<Staff>,
  ) {}

  // ── public API ────────────────────────────────────────────────────────────

  /** A booking was confirmed (accept, or a reassign of a confirmed booking). */
  async onBookingStateChanged(bookingId: string): Promise<void> {
    try {
      await this.handleStateChanged(bookingId);
    } catch (err) {
      this.logger.error(
        `Staff state-sync mail failed for booking ${bookingId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /** A mailed booking ended as CANCELLED (client/owner cancel, decline, expiry). */
  async onBookingCancelled(bookingId: string): Promise<void> {
    try {
      await this.handleCancelled(bookingId);
    } catch (err) {
      this.logger.error(
        `Staff cancellation mail failed for booking ${bookingId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * HAI-18 §5: sent once when an e-mail + consent is first saved (or re-confirmed).
   * Fire-and-forget: a failure never fails the staff write. HAI-19 Fix 1: the unsubscribe
   * link is the stable HMAC token of the stored consent — nothing is rotated or written.
   */
  async sendInfoMail(params: {
    providerId: string;
    staffId: string;
    to: string;
    displayName: string;
  }): Promise<void> {
    try {
      const provider = await this.providerRepo.findOne({
        where: { id: params.providerId },
        relations: ['user'],
      });
      if (!provider) return;
      const staff = await this.staffRepo.findOne({
        where: { id: params.staffId, providerId: params.providerId },
      });
      if (!staff || !staff.emailConsentAt) return;

      const unsubscribeUrl = this.unsubscribeUrl(
        buildUnsubscribeToken(staff.id, staff.emailConsentAt),
      );
      const privacyUrl = this.privacyUrl();
      const { subject, text, html } = this.renderInfoMail(
        params.displayName,
        provider.businessName,
        this.ownerName(provider),
        unsubscribeUrl,
        privacyUrl,
      );
      await sendEmail({
        to: params.to,
        subject,
        text,
        html,
        headers: this.unsubscribeHeaders(unsubscribeUrl),
      });
    } catch (err) {
      this.logger.error(
        `Staff info mail failed for staff ${params.staffId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * HAI-18 §3.4 / HAI-19 Fix 1: opt a team member out. The token is `<staffId>.<sig>` of the
   * staff row's *current* `emailConsentAt`; a mismatch, an unknown id or a missing consent is
   * a no-op, so the public endpoint answers the same neutral page without disclosing anything.
   */
  async unsubscribe(rawToken: string): Promise<void> {
    const token = (rawToken ?? '').trim();
    if (!token) return;
    const dot = token.indexOf('.');
    if (dot <= 0) return;
    const staffId = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    if (!UUID_RE.test(staffId)) return;
    const staff = await this.staffRepo.findOne({ where: { id: staffId } });
    if (!staff || !staff.emailConsentAt) return;
    if (!this.signaturesEqual(sig, unsubscribeSignature(staffId, staff.emailConsentAt.getTime()))) {
      return;
    }
    if (staff.emailOptOutAt) return; // idempotent — keep the first opt-out timestamp
    await this.staffRepo.update(staff.id, { emailOptOutAt: new Date() });
  }

  // ── decision ──────────────────────────────────────────────────────────────

  private async handleStateChanged(bookingId: string): Promise<void> {
    const booking = await this.loadBooking(bookingId);
    if (!booking) return;
    if (booking.status !== BookingStatus.CONFIRMED) return;
    const provider = booking.provider;
    if (!provider || !this.isTeamProvider(provider)) return;

    const newStaffId = booking.staffId;
    if (!newStaffId) return;
    const newStaff = await this.staffRepo.findOne({
      where: { id: newStaffId, providerId: provider.id },
    });

    const recordStaffId = booking.staffEmailedStaffId ?? null;
    const recordSlot: MailSlot = {
      date: booking.staffEmailedDate ?? booking.scheduledDate,
      time: this.hhmm(booking.staffEmailedTime) ?? this.hhmm(booking.scheduledTime) ?? '',
    };
    const slot: MailSlot = {
      date: booking.scheduledDate,
      time: this.hhmm(booking.scheduledTime) ?? '',
    };

    if (!recordStaffId) {
      // Nothing mailed yet → „Neuer Termin".
      if (!this.canEmail(newStaff)) return;
      const sent = await this.sendBookingMail('new', provider, booking, newStaff, slot);
      if (sent) await this.recordEmailed(booking.id, newStaff.id, slot);
      return;
    }

    if (recordStaffId === newStaffId) {
      // Same person: another slot reads as „verschoben", the same slot is a no-op.
      if (recordSlot.date === slot.date && recordSlot.time === slot.time) return;
      if (!this.canEmail(newStaff)) return;
      const sent = await this.sendBookingMail('moved', provider, booking, newStaff, slot, recordSlot);
      if (sent) await this.recordEmailed(booking.id, newStaff.id, slot);
      return;
    }

    // Other person: the old one is told it was reassigned away, the new one gets it.
    const oldStaff = await this.staffRepo.findOne({
      where: { id: recordStaffId, providerId: provider.id },
    });
    if (this.canEmail(oldStaff)) {
      await this.sendBookingMail('reassigned', provider, booking, oldStaff as Staff, recordSlot);
    }
    if (this.canEmail(newStaff)) {
      const sent = await this.sendBookingMail('new', provider, booking, newStaff, slot);
      if (sent) await this.recordEmailed(booking.id, newStaff.id, slot);
    } else {
      // HAI-19 Fix 4.1: never keep pointing at a person the salon can no longer reach.
      await this.clearEmailedRecord(booking.id);
    }
  }

  private async handleCancelled(bookingId: string): Promise<void> {
    const booking = await this.loadBooking(bookingId);
    if (!booking) return;
    const provider = booking.provider;
    if (!provider || !this.isTeamProvider(provider)) return;
    // HAI-19 Fix 4.2: only a booking that actually ended as CANCELLED. Declining a request
    // also lands in `BookingStatus.CANCELLED` — the enum has no separate DECLINED value.
    if (booking.status !== BookingStatus.CANCELLED) return;

    const recordStaffId = booking.staffEmailedStaffId ?? null;
    if (!recordStaffId) return; // never mailed → nothing (spec §5)
    const staff = await this.staffRepo.findOne({
      where: { id: recordStaffId, providerId: provider.id },
    });
    if (!this.canEmail(staff)) return;

    const slot: MailSlot = {
      date: booking.staffEmailedDate ?? booking.scheduledDate,
      time: this.hhmm(booking.staffEmailedTime) ?? this.hhmm(booking.scheduledTime) ?? '',
    };
    await this.sendBookingMail('cancelled', provider, booking, staff as Staff, slot);
    // HAI-19 Fix 4.2: clear the record after the „storniert" mail, so a second call is a no-op.
    await this.clearEmailedRecord(booking.id);
  }

  // ── send ──────────────────────────────────────────────────────────────────

  private async sendBookingMail(
    kind: StaffMailKind,
    provider: Provider,
    booking: Booking,
    staff: Staff,
    slot: MailSlot,
    prevSlot?: MailSlot,
  ): Promise<boolean> {
    if (!staff.email || !staff.emailConsentAt) return false;
    try {
      // HAI-19 Fix 1: the link is derived from the stored consent — no staff-row write.
      const unsubscribeUrl = this.unsubscribeUrl(
        buildUnsubscribeToken(staff.id, staff.emailConsentAt),
      );
      const privacyUrl = this.privacyUrl();
      const endTime = this.endTime(slot.time, this.totalDurationMin(booking));
      const data = {
        businessName: provider.businessName,
        addressLine: this.addressLine(provider),
        ownerName: this.ownerName(provider),
        staffName: staff.displayName,
        clientName: this.clientDisplayName(booking.client),
        serviceNames: (booking.services ?? []).map((s) => s.name),
        date: slot.date,
        startTime: slot.time,
        endTime,
        durationMin: this.totalDurationMin(booking),
        prevDate: prevSlot?.date,
        prevTime: prevSlot?.time,
        unsubscribeUrl,
        privacyUrl,
      };
      const { subject, text, html } = this.renderBookingMail(kind, data);
      await sendEmail({
        to: staff.email,
        subject,
        text,
        html,
        headers: this.unsubscribeHeaders(unsubscribeUrl),
        attachments: [this.icsAttachment(kind, booking, staff, data, slot)],
      });
      return true;
    } catch (err) {
      this.logger.error(
        `Staff e-mail (${kind}) failed for booking ${booking.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  private icsAttachment(
    kind: StaffMailKind,
    booking: Booking,
    staff: Staff,
    data: {
      businessName: string;
      addressLine: string;
      serviceNames: string[];
      startTime: string;
      endTime: string;
    },
    slot: MailSlot,
  ): SendEmailAttachment {
    const method = kind === 'cancelled' || kind === 'reassigned' ? 'CANCEL' : 'REQUEST';
    const summary = `${HEADING[kind]} bei ${data.businessName}`;
    const ics = buildIcsEvent({
      bookingId: booking.id,
      staffId: staff.id,
      domain: this.icsDomain(),
      // HAI-19 Fix 5: always-increasing SEQUENCE — whole seconds since the fixed epoch.
      sequence: Math.floor((Date.now() - ICS_SEQUENCE_EPOCH_MS) / 1000),
      method,
      summary,
      location: data.addressLine,
      description: data.serviceNames.join(', '),
      startUtcMs: berlinWallClockToUtcMs(slot.date, data.startTime),
      endUtcMs: berlinWallClockToUtcMs(slot.date, data.endTime),
      stampUtcMs: Date.now(),
    });
    return {
      name: 'termin.ics',
      content: Buffer.from(ics, 'utf8').toString('base64'),
      contentType: 'text/calendar',
    };
  }

  // ── gating + state ────────────────────────────────────────────────────────

  private isTeamProvider(provider: Provider): boolean {
    return (
      isTeamFeatureEnabled(provider.id) && TEAM_PROVIDER_TYPES.includes(provider.providerType)
    );
  }

  /** Spec §5: not the owner, has an e-mail, has consent, has not opted out. */
  private canEmail(staff: Staff | null | undefined): staff is Staff {
    if (!staff) return false;
    if (staff.isOwner) return false;
    if (!staff.email) return false;
    if (!staff.emailConsentAt) return false;
    if (staff.emailOptOutAt) return false;
    return true;
  }

  private async recordEmailed(bookingId: string, staffId: string, slot: MailSlot): Promise<void> {
    await this.bookingRepo.update(bookingId, {
      staffEmailedStaffId: staffId,
      staffEmailedDate: slot.date,
      staffEmailedTime: slot.time,
    });
  }

  /** HAI-19 Fix 4: forget who was mailed, so a later event does not mail a stale person. */
  private async clearEmailedRecord(bookingId: string): Promise<void> {
    await this.bookingRepo.update(bookingId, {
      staffEmailedStaffId: null,
      staffEmailedDate: null,
      staffEmailedTime: null,
    });
  }

  /** HAI-19 Fix 1: constant-time compare; a length difference already means "not equal". */
  private signaturesEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }

  /** HAI-19 Fix 3: the salon owner's first name, or the salon name as a fallback. */
  private ownerName(provider: Provider): string {
    return provider.user?.firstName?.trim() || provider.businessName;
  }

  private loadBooking(bookingId: string): Promise<Booking | null> {
    return this.bookingRepo.findOne({
      where: { id: bookingId },
      relations: ['provider', 'provider.user', 'client', 'services'],
    });
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  private hhmm(time: string | null | undefined): string | null {
    if (!time) return null;
    return time.slice(0, 5);
  }

  private totalDurationMin(booking: Booking): number {
    return (booking.services ?? []).reduce((sum, s) => sum + Number(s.durationMin ?? 0), 0);
  }

  private endTime(start: string, durationMin: number): string {
    const [h, m] = start.slice(0, 5).split(':').map(Number);
    const total = h * 60 + m + durationMin;
    const hh = Math.floor((total % 1440) / 60)
      .toString()
      .padStart(2, '0');
    const mm = (total % 60).toString().padStart(2, '0');
    return `${hh}:${mm}`;
  }

  private clientDisplayName(client?: User | null): string {
    if (!client) return '';
    const first = client.firstName ?? '';
    const lastInitial = client.lastName ? `${client.lastName.charAt(0)}.` : '';
    return `${first}${lastInitial ? ` ${lastInitial}` : ''}`.trim();
  }

  private addressLine(provider: Provider): string {
    const street = [provider.street, provider.houseNumber].filter(Boolean).join(' ');
    const city = [provider.postalCode, provider.city].filter(Boolean).join(' ');
    return [street, city].filter(Boolean).join(', ');
  }

  private icsDomain(): string {
    const base = process.env.PUBLIC_API_BASE_URL?.trim();
    if (base) {
      try {
        return new URL(base).hostname || ICS_DOMAIN_FALLBACK;
      } catch {
        return ICS_DOMAIN_FALLBACK;
      }
    }
    return ICS_DOMAIN_FALLBACK;
  }

  private publicApiBaseUrl(): string {
    return process.env.PUBLIC_API_BASE_URL?.trim() || PUBLIC_API_BASE_URL_FALLBACK;
  }

  private privacyUrl(): string {
    return process.env.PRIVACY_URL?.trim() || PRIVACY_URL_FALLBACK;
  }

  private unsubscribeUrl(rawToken: string): string {
    return `${this.publicApiBaseUrl()}/api/v1/staff-email/unsubscribe?token=${encodeURIComponent(rawToken)}`;
  }

  private unsubscribeHeaders(unsubscribeUrl: string): Record<string, string> {
    return {
      'List-Unsubscribe': `<${unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
  }

  // ── templates (spec §6 rule 6: table HTML + plain text) ────────────────────

  /**
   * HAI-19 Fix 3: the design-board copy. `{Name}` = the staff member, `{Owner}` = the salon
   * owner's first name. Headings, subjects, rows and the closing note per mail kind.
   */
  private renderBookingMail(
    kind: StaffMailKind,
    data: {
      businessName: string;
      addressLine: string;
      ownerName: string;
      staffName: string;
      clientName: string;
      serviceNames: string[];
      date: string;
      startTime: string;
      endTime: string;
      durationMin: number;
      prevDate?: string;
      prevTime?: string;
      unsubscribeUrl: string;
      privacyUrl: string;
    },
  ): { subject: string; text: string; html: string } {
    const heading = HEADING[kind];
    const shortDate = formatGermanDate(data.date, 'short');
    const longDate = formatGermanDate(data.date, 'long');
    const services = data.serviceNames.join(', ');
    const timeRange = `${data.startTime} – ${data.endTime}`;
    const place = `${data.businessName}, ${data.addressLine}`;

    let subject: string;
    let lead: string;
    let rows: Array<[string, string]>;
    let note: string | null = null;

    if (kind === 'new') {
      subject = `Neuer Termin: ${shortDate} um ${data.startTime} – ${services}`;
      lead = `Hallo ${data.staffName}, bei ${data.businessName} wurde ein Termin für dich bestätigt:`;
      rows = [
        ['Datum', longDate],
        ['Uhrzeit', `${timeRange} Uhr`],
        ['Dauer', `${data.durationMin} Min`],
        ['Service', services],
        ['Kund:in', data.clientName],
        ['Ort', place],
      ];
      note = `Fragen oder Änderungen? Bitte wende dich direkt an ${data.ownerName} vom Salon.`;
    } else if (kind === 'moved') {
      subject = `Termin verschoben: jetzt ${shortDate} um ${data.startTime}`;
      lead = `Hallo ${data.staffName}, ein Termin mit dir wurde verschoben:`;
      rows = [
        ['Vorher', `${formatGermanDate(data.prevDate ?? data.date, 'short')}, ${data.prevTime ?? data.startTime}`],
        ['Neu', `${shortDate}, ${timeRange}`],
        ['Dauer', `${data.durationMin} Min`],
        ['Service', services],
        ['Kund:in', data.clientName],
        ['Ort', place],
      ];
    } else if (kind === 'cancelled') {
      subject = `Termin storniert: ${shortDate} um ${data.startTime}`;
      lead = `Hallo ${data.staffName}, dieser Termin findet nicht statt:`;
      rows = [
        ['Datum', shortDate],
        ['Uhrzeit', timeRange],
        ['Service', services],
      ];
    } else {
      subject = `Termin neu zugeteilt: ${shortDate} um ${data.startTime}`;
      lead =
        `Hallo ${data.staffName}, ${data.ownerName} hat diesen Termin einem anderen ` +
        'Teammitglied zugeteilt. Du musst nichts tun.';
      rows = [
        ['Datum', shortDate],
        ['Uhrzeit', timeRange],
        ['Service', services],
      ];
    }

    const footerText = this.footerText(data.businessName, data.unsubscribeUrl, data.privacyUrl);
    const text = [
      heading,
      '',
      lead,
      '',
      ...rows.map(([label, value]) => `${label}: ${value}`),
      ...(note ? ['', note] : []),
      '',
      footerText,
    ].join('\n');

    const html = this.renderTableHtml(
      heading,
      lead,
      rows,
      note,
      data.unsubscribeUrl,
      data.privacyUrl,
      data.businessName,
    );
    return { subject, text, html };
  }

  private renderInfoMail(
    staffName: string,
    businessName: string,
    ownerName: string,
    unsubscribeUrl: string,
    privacyUrl: string,
  ): { subject: string; text: string; html: string } {
    const subject = `Du wurdest bei ${businessName} eingetragen`;
    const body =
      `Hallo ${staffName}, ${ownerName} hat dich im Salon ${businessName} bei HairConnekt ` +
      'als Teammitglied eingetragen. Du bekommst ab jetzt eine E-Mail, wenn ein Termin mit dir ' +
      'bestätigt, verschoben, storniert oder neu zugeteilt wird. Gespeichert sind dein Name, ' +
      'ggf. ein Foto, diese E-Mail-Adresse, deine Services, Arbeitszeiten und Abwesenheiten. ' +
      'Du brauchst kein Konto. Mehr in unserer Datenschutzerklärung.';

    const text = [
      subject,
      '',
      body,
      '',
      this.footerText(businessName, unsubscribeUrl, privacyUrl),
    ].join('\n');

    const html = `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:24px;background-color:#f9fafb;">
  <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;max-width:560px;background-color:#ffffff;border:1px solid #e5e7eb;">
    <tr><td style="padding:20px;">
      <h1 style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:20px;color:#111827;">${escapeHtml(subject)}</h1>
      <p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;color:#374151;">${escapeHtml(body)}</p>
      ${this.footerHtml(unsubscribeUrl, privacyUrl, businessName)}
    </td></tr>
  </table>
</body></html>`;
    return { subject, text, html };
  }

  private renderTableHtml(
    heading: string,
    lead: string,
    rows: Array<[string, string]>,
    note: string | null,
    unsubscribeUrl: string,
    privacyUrl: string,
    businessName: string,
  ): string {
    const rowHtml = rows
      .map(
        ([label, value]) =>
          '<tr>' +
          `<td style="padding:8px 12px;border-bottom:1px solid #eee;font-family:Arial,sans-serif;font-size:14px;color:#6b7280;">${escapeHtml(label)}</td>` +
          `<td style="padding:8px 12px;border-bottom:1px solid #eee;font-family:Arial,sans-serif;font-size:14px;color:#111827;">${escapeHtml(value)}</td>` +
          '</tr>',
      )
      .join('');
    const noteHtml = note
      ? `<p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;color:#374151;">${escapeHtml(note)}</p>`
      : '';

    return `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:24px;background-color:#f9fafb;">
  <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;max-width:560px;background-color:#ffffff;border:1px solid #e5e7eb;">
    <tr><td style="padding:20px;">
      <h1 style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:20px;color:#111827;">${escapeHtml(heading)}</h1>
      <p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;color:#374151;">${escapeHtml(lead)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;">
        ${rowHtml}
      </table>
      ${noteHtml}
      ${this.footerHtml(unsubscribeUrl, privacyUrl, businessName)}
    </td></tr>
  </table>
</body></html>`;
  }

  /** HAI-19 Fix 3: the shared plain-text footer of every mail. */
  private footerText(businessName: string, unsubscribeUrl: string, privacyUrl: string): string {
    return (
      `Du bekommst diese E-Mail, weil ${businessName} dich bei HairConnekt als Teammitglied eingetragen hat.\n` +
      `Keine E-Mails mehr erhalten: ${unsubscribeUrl}\n` +
      `Datenschutz: ${privacyUrl}`
    );
  }

  /** HAI-19 Fix 3: the shared HTML footer of every mail. */
  private footerHtml(unsubscribeUrl: string, privacyUrl: string, businessName: string): string {
    const linkStyle =
      'font-family:Arial,sans-serif;font-size:12px;color:#6b7280;text-decoration:underline;';
    return (
      '<p style="margin:16px 0 4px;font-family:Arial,sans-serif;font-size:12px;color:#6b7280;">' +
      `Du bekommst diese E-Mail, weil ${escapeHtml(businessName)} dich bei HairConnekt als Teammitglied eingetragen hat.` +
      '</p>' +
      '<p style="margin:0;font-family:Arial,sans-serif;font-size:12px;color:#6b7280;">' +
      `<a href="${escapeHtml(unsubscribeUrl)}" style="${linkStyle}">Keine E-Mails mehr erhalten</a> · ` +
      `<a href="${escapeHtml(privacyUrl)}" style="${linkStyle}">Datenschutz</a>` +
      '</p>'
    );
  }
}
