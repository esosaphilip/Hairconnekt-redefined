import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createHash, randomBytes } from 'crypto';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Provider } from '../entities/provider.entity';
import { Staff } from '../entities/staff.entity';
import { User } from '../entities/user.entity';
import { isTeamFeatureEnabled } from '../common/utils/salon-team-mode.util';
import { berlinWallClockToUtcMs } from '../common/utils/berlin-time.util';
import { TEAM_PROVIDER_TYPES } from './staff-constants';
import { sendEmail, SendEmailAttachment } from '../common/email/mailer';

const ICS_DOMAIN_FALLBACK = 'hairconnekt.de';
const PUBLIC_API_BASE_URL_FALLBACK = 'http://localhost:3000';
const PRIVACY_URL_FALLBACK = 'https://hairconnekt.de/datenschutz';

/** The four booking-related team mails plus the one-off info mail (spec 1.0.7 §5). */
type StaffMailKind = 'new' | 'moved' | 'reassigned' | 'cancelled';

/** One slot as the person was told about it. */
interface MailSlot {
  date: string;
  time: string;
}

export interface BuildIcsEventOptions {
  bookingId: string;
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
    `UID:${opts.bookingId}@${opts.domain}`,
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

/** A fresh base64url unsubscribe token (same pattern as invitations). */
export function genUnsubscribeToken(): string {
  return randomBytes(32).toString('base64url');
}

/** sha256 (lower-case hex) of an unsubscribe token. */
export function hashUnsubscribeToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex').toLowerCase();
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
   * Fire-and-forget: a failure never fails the staff write. The unsubscribe hash is
   * always rotated before sending, so only a hash is ever stored (spec §1.1).
   */
  async sendInfoMail(params: {
    providerId: string;
    staffId: string;
    to: string;
    displayName: string;
  }): Promise<void> {
    try {
      const provider = await this.providerRepo.findOne({ where: { id: params.providerId } });
      if (!provider) return;
      const staff = await this.staffRepo.findOne({
        where: { id: params.staffId, providerId: params.providerId },
      });
      if (!staff) return;

      const raw = await this.rotateUnsubscribeToken(staff);
      const unsubscribeUrl = this.unsubscribeUrl(raw);
      const privacyUrl = this.privacyUrl();
      const { subject, text, html } = this.renderInfoMail(
        params.displayName,
        provider.businessName,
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
   * HAI-18 §3.4: opt a team member out. Unknown or empty tokens are a no-op, so the
   * public endpoint answers the same neutral page without disclosing anything.
   */
  async unsubscribe(rawToken: string): Promise<void> {
    const token = (rawToken ?? '').trim();
    if (!token) return;
    const staff = await this.staffRepo.findOne({
      where: { emailUnsubscribeTokenHash: hashUnsubscribeToken(token) },
    });
    if (!staff) return;
    if (staff.emailOptOutAt) return; // idempotent — keep the first opt-out timestamp
    staff.emailOptOutAt = new Date();
    await this.staffRepo.save(staff);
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
      const sent = await this.sendBookingMail('new', provider, booking, newStaff, slot, 0);
      if (sent) await this.recordEmailed(booking.id, newStaff.id, slot);
      return;
    }

    if (recordStaffId === newStaffId) {
      // Same person: another slot reads as „verschoben", the same slot is a no-op.
      if (recordSlot.date === slot.date && recordSlot.time === slot.time) return;
      if (!this.canEmail(newStaff)) return;
      const sent = await this.sendBookingMail('moved', provider, booking, newStaff, slot, 1);
      if (sent) await this.recordEmailed(booking.id, newStaff.id, slot);
      return;
    }

    // Other person: the old one is told it was reassigned away, the new one gets it.
    const oldStaff = await this.staffRepo.findOne({
      where: { id: recordStaffId, providerId: provider.id },
    });
    if (this.canEmail(oldStaff)) {
      await this.sendBookingMail('reassigned', provider, booking, oldStaff as Staff, recordSlot, 1);
    }
    if (this.canEmail(newStaff)) {
      const sent = await this.sendBookingMail('new', provider, booking, newStaff, slot, 0);
      if (sent) await this.recordEmailed(booking.id, newStaff.id, slot);
    }
  }

  private async handleCancelled(bookingId: string): Promise<void> {
    const booking = await this.loadBooking(bookingId);
    if (!booking) return;
    const provider = booking.provider;
    if (!provider || !this.isTeamProvider(provider)) return;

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
    await this.sendBookingMail('cancelled', provider, booking, staff as Staff, slot, 1);
  }

  // ── send ──────────────────────────────────────────────────────────────────

  private async sendBookingMail(
    kind: StaffMailKind,
    provider: Provider,
    booking: Booking,
    staff: Staff,
    slot: MailSlot,
    sequence: number,
  ): Promise<boolean> {
    if (!staff.email) return false;
    try {
      const raw = await this.rotateUnsubscribeToken(staff);
      const unsubscribeUrl = this.unsubscribeUrl(raw);
      const privacyUrl = this.privacyUrl();
      const endTime = this.endTime(slot.time, this.totalDurationMin(booking));
      const data = {
        businessName: provider.businessName,
        addressLine: this.addressLine(provider),
        clientName: this.clientDisplayName(booking.client),
        serviceNames: (booking.services ?? []).map((s) => s.name),
        date: slot.date,
        startTime: slot.time,
        endTime,
        durationMin: this.totalDurationMin(booking),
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
        attachments: [this.icsAttachment(kind, provider, booking, data, slot, sequence)],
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
    provider: Provider,
    booking: Booking,
    data: {
      businessName: string;
      addressLine: string;
      serviceNames: string[];
      startTime: string;
      endTime: string;
    },
    slot: MailSlot,
    sequence: number,
  ): SendEmailAttachment {
    const method = kind === 'cancelled' || kind === 'reassigned' ? 'CANCEL' : 'REQUEST';
    const summary = `${HEADING[kind]} bei ${data.businessName}`;
    const ics = buildIcsEvent({
      bookingId: booking.id,
      domain: this.icsDomain(),
      sequence,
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

  private async rotateUnsubscribeToken(staff: Staff): Promise<string> {
    const raw = genUnsubscribeToken();
    staff.emailUnsubscribeTokenHash = hashUnsubscribeToken(raw);
    await this.staffRepo.update(staff.id, {
      emailUnsubscribeTokenHash: staff.emailUnsubscribeTokenHash,
    });
    return raw;
  }

  private loadBooking(bookingId: string): Promise<Booking | null> {
    return this.bookingRepo.findOne({
      where: { id: bookingId },
      relations: ['provider', 'client', 'services'],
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

  private renderBookingMail(
    kind: StaffMailKind,
    data: {
      businessName: string;
      addressLine: string;
      clientName: string;
      serviceNames: string[];
      date: string;
      startTime: string;
      endTime: string;
      durationMin: number;
      unsubscribeUrl: string;
      privacyUrl: string;
    },
  ): { subject: string; text: string; html: string } {
    const heading = HEADING[kind];
    const lead =
      kind === 'new'
        ? `Du hast einen neuen Termin im Salon ${data.businessName}.`
        : kind === 'moved'
          ? `Dein Termin im Salon ${data.businessName} wurde verschoben.`
          : kind === 'reassigned'
            ? 'Der folgende Termin wurde dir neu zugeteilt.'
            : 'Der folgende Termin wurde storniert.';

    const rows: Array<[string, string]> = [
      ['Kunde', data.clientName],
      ['Leistungen', data.serviceNames.join(', ')],
      ['Datum', data.date],
      ['Zeit', `${data.startTime} – ${data.endTime}`],
      ['Dauer', `${data.durationMin} Min`],
      ['Salon', data.businessName],
      ['Adresse', data.addressLine],
    ];

    const subject = `${heading} bei ${data.businessName}`;
    const text = [
      heading,
      '',
      lead,
      '',
      ...rows.map(([label, value]) => `${label}: ${value}`),
      '',
      `Termin-E-Mails abmelden: ${data.unsubscribeUrl}`,
      `Datenschutzerklärung: ${data.privacyUrl}`,
    ].join('\n');

    const html = this.renderTableHtml(heading, lead, rows, data.unsubscribeUrl, data.privacyUrl);
    return { subject, text, html };
  }

  private renderInfoMail(
    staffName: string,
    businessName: string,
    unsubscribeUrl: string,
    privacyUrl: string,
  ): { subject: string; text: string; html: string } {
    const heading = `Deine E-Mail-Adresse bei ${businessName}`;
    const lead = `Hallo ${staffName}, du erhältst ab jetzt Termin-E-Mails von ${businessName}.`;
    const privacyText =
      'Gespeichert sind dein Name, ggf. ein Foto, diese E-Mail-Adresse, deine Services, ' +
      'Arbeitszeiten und Abwesenheiten.';
    const usageText =
      'Du bekommst eine E-Mail, wenn ein Termin bestätigt, verschoben, storniert oder dir neu zugeteilt wird.';

    const subject = `Deine E-Mail-Adresse bei ${businessName}`;
    const text = [
      heading,
      '',
      lead,
      '',
      privacyText,
      usageText,
      '',
      `Termin-E-Mails abmelden: ${unsubscribeUrl}`,
      `Datenschutzerklärung: ${privacyUrl}`,
    ].join('\n');

    const html = `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:24px;background-color:#f9fafb;">
  <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;max-width:560px;background-color:#ffffff;border:1px solid #e5e7eb;">
    <tr><td style="padding:20px;">
      <h1 style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:20px;color:#111827;">${escapeHtml(heading)}</h1>
      <p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;color:#374151;">${escapeHtml(lead)}</p>
      <p style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:14px;color:#374151;">${escapeHtml(privacyText)}</p>
      <p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;color:#374151;">${escapeHtml(usageText)}</p>
      ${this.footerHtml(unsubscribeUrl, privacyUrl)}
    </td></tr>
  </table>
</body></html>`;
    return { subject, text, html };
  }

  private renderTableHtml(
    heading: string,
    lead: string,
    rows: Array<[string, string]>,
    unsubscribeUrl: string,
    privacyUrl: string,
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

    return `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:24px;background-color:#f9fafb;">
  <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;max-width:560px;background-color:#ffffff;border:1px solid #e5e7eb;">
    <tr><td style="padding:20px;">
      <h1 style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:20px;color:#111827;">${escapeHtml(heading)}</h1>
      <p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;color:#374151;">${escapeHtml(lead)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;">
        ${rowHtml}
      </table>
      ${this.footerHtml(unsubscribeUrl, privacyUrl)}
    </td></tr>
  </table>
</body></html>`;
  }

  private footerHtml(unsubscribeUrl: string, privacyUrl: string): string {
    const linkStyle =
      'font-family:Arial,sans-serif;font-size:12px;color:#6b7280;text-decoration:underline;';
    return (
      '<p style="margin:16px 0 4px;font-family:Arial,sans-serif;font-size:12px;color:#6b7280;">' +
      `<a href="${escapeHtml(unsubscribeUrl)}" style="${linkStyle}">Termin-E-Mails abmelden</a> · ` +
      `<a href="${escapeHtml(privacyUrl)}" style="${linkStyle}">Datenschutzerklärung</a>` +
      '</p>'
    );
  }
}
