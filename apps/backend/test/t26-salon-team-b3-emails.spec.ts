import request from 'supertest';
import { createHash, randomBytes } from 'crypto';
import { BrevoClient } from '@getbrevo/brevo';
import {
  createTestApp,
  closeTestApp,
  truncateAllTables,
  isDatabaseAvailable,
  TestAppContext,
} from './test-bootstrap';
import { createTestProvider, createTestClient, futureDateOnWeekday } from './test-factories';
import { Provider, ProviderType } from '../src/entities/provider.entity';
import { AvailabilitySchedule } from '../src/entities/availability-schedule.entity';
import { Service } from '../src/entities/service.entity';
import { Staff } from '../src/entities/staff.entity';
import { StaffSchedule } from '../src/entities/staff-schedule.entity';
import { Booking, BookingStatus } from '../src/entities/booking.entity';
import { AppointmentSchedulerService } from '../src/bookings/appointment-scheduler.service';
import { berlinWallClockToUtcMs } from '../src/common/utils/berlin-time.util';
import { fakeMailer } from './fake-services';

/** Deterministic, collision-free booking numbers. */
let directBookingSeq = 0;

/** Every throttled call gets its own client IP so the global IP guard never accumulates. */
let throttleIpSeq = 0;
const nextClientIp = () => `198.51.100.${(throttleIpSeq++ % 200) + 1}`;

/** Seven-day weekly hours (0 = Sunday). `openDays` are open `open`–`close`. */
function weekly(openDays: number[], open = '10:00', close = '18:00') {
  return Array.from({ length: 7 }, (_, day) => {
    const isOpen = openDays.includes(day);
    return {
      dayOfWeek: day,
      isOpen,
      openTime: isOpen ? open : null,
      closeTime: isOpen ? close : null,
    };
  });
}

const MON_SAT = [1, 2, 3, 4, 5, 6];
const WED = () => futureDateOnWeekday(3, 7);
const THU = () => futureDateOnWeekday(4, 8);

/**
 * HAI-18: `StaffMailService` does not exist yet (tests first). Loading it lazily keeps the
 * suite compiling and reports one red test per behaviour instead of one file-level error.
 */
const loadStaffMailModule = (): any => require('../src/providers/staff-mail.service');

describe('T26: Salon & Barbershop B3 — team e-mails (state-synced new/moved/cancelled/reassigned), .ics, info mail, unsubscribe', () => {
  let ctx: TestAppContext;
  let dbReady = false;

  const PREV_MODE = process.env.SALON_TEAM_MODE;
  const PREV_IDS = process.env.SALON_TEAM_MODE_PROVIDER_IDS;

  beforeAll(async () => {
    dbReady = await isDatabaseAvailable();
    if (dbReady) {
      ctx = await createTestApp();
    }
  });

  afterAll(async () => {
    await closeTestApp();
  });

  beforeEach(async () => {
    process.env.SALON_TEAM_MODE = 'off';
    process.env.SALON_TEAM_MODE_PROVIDER_IDS = '';
    fakeMailer.clear();
    if (dbReady && ctx) {
      await truncateAllTables(ctx.dataSource);
    }
  });

  afterEach(() => {
    if (PREV_MODE === undefined) delete process.env.SALON_TEAM_MODE;
    else process.env.SALON_TEAM_MODE = PREV_MODE;
    if (PREV_IDS === undefined) delete process.env.SALON_TEAM_MODE_PROVIDER_IDS;
    else process.env.SALON_TEAM_MODE_PROVIDER_IDS = PREV_IDS;
  });

  const setMode = (mode: string | undefined, ids?: string) => {
    if (mode === undefined) delete process.env.SALON_TEAM_MODE;
    else process.env.SALON_TEAM_MODE = mode;
    if (ids === undefined) delete process.env.SALON_TEAM_MODE_PROVIDER_IDS;
    else process.env.SALON_TEAM_MODE_PROVIDER_IDS = ids;
  };

  const runTest = (testFn: () => Promise<void>) => {
    return async () => {
      if (!dbReady) {
        console.warn('Skipping test: Database not available locally (runs in CI container)');
        return;
      }
      await testFn();
    };
  };

  // ── fixtures ─────────────────────────────────────────────────────────────

  const setSalonHours = async (providerId: string, openDays: number[], open = '10:00', close = '18:00') => {
    const repo = ctx.dataSource.getRepository(AvailabilitySchedule);
    for (const day of weekly(openDays, open, close)) {
      const row = await repo.findOne({ where: { providerId, dayOfWeek: day.dayOfWeek } });
      if (!row) continue;
      row.isOpen = day.isOpen;
      row.openTime = day.openTime as string;
      row.closeTime = day.closeTime as string;
      await repo.save(row);
    }
  };

  const setBuffer = (providerId: string, bufferMinutes: number) =>
    ctx.dataSource.getRepository(Provider).update(providerId, { bufferMinutes });

  const makeStaff = async (
    provider: Provider,
    opts: {
      displayName: string;
      services?: Service[];
      openDays?: number[];
      open?: string;
      close?: string;
      isOwner?: boolean;
      sortOrder?: number;
    },
  ) => {
    const staffRepo = ctx.dataSource.getRepository(Staff);
    const schedRepo = ctx.dataSource.getRepository(StaffSchedule);
    const staff = await staffRepo.save(
      staffRepo.create({
        providerId: provider.id,
        userId: opts.isOwner ? provider.userId : null,
        isOwner: opts.isOwner ?? false,
        displayName: opts.displayName,
        avatarUrl: null,
        isBookable: true,
        sortOrder: opts.sortOrder ?? 0,
        services: opts.services ?? [],
      }),
    );
    const days = weekly(opts.openDays ?? MON_SAT, opts.open ?? '10:00', opts.close ?? '18:00');
    await schedRepo.save(
      days.map((d) =>
        schedRepo.create({
          staffId: staff.id,
          dayOfWeek: d.dayOfWeek,
          isOpen: d.isOpen,
          openTime: d.openTime,
          closeTime: d.closeTime,
        }),
      ),
    );
    return staff;
  };

  const directBooking = async (opts: {
    providerId: string;
    clientId: string;
    services: Service[];
    scheduledDate: string;
    scheduledTime: string;
    status?: BookingStatus;
    staffId?: string | null;
    requestedStaffId?: string | null;
  }) => {
    const repo = ctx.dataSource.getRepository(Booking);
    const total = opts.services.reduce((sum, s) => sum + Number(s.price), 0);
    return repo.save(
      repo.create({
        bookingNumber: `TST-${(++directBookingSeq).toString().padStart(6, '0')}`,
        clientId: opts.clientId,
        providerId: opts.providerId,
        status: opts.status ?? BookingStatus.PENDING,
        scheduledDate: opts.scheduledDate,
        scheduledTime: opts.scheduledTime,
        totalPrice: total,
        services: opts.services,
        isMobile: false,
        staffId: opts.staffId ?? null,
        requestedStaffId: opts.requestedStaffId ?? null,
      }),
    );
  };

  const bookingRow = (id: string) =>
    ctx.dataSource.getRepository(Booking).findOneByOrFail({ id });

  /** The `bookings` state-sync record (HAI-18), read via SQL so the entity type is untouched. */
  const mailRecord = async (bookingId: string) => {
    const rows = await ctx.dataSource.query(
      `SELECT "staffEmailedStaffId" AS sid,
              to_char("staffEmailedDate", 'YYYY-MM-DD') AS sdate,
              "staffEmailedTime" AS stime
         FROM bookings WHERE id = $1`,
      [bookingId],
    );
    const row = rows[0] ?? {};
    return {
      sid: row.sid ?? null,
      sdate: row.sdate ?? null,
      // `time` comes back as `HH:MM:SS`; the record is written as `HH:MM`.
      stime: row.stime == null ? null : String(row.stime).slice(0, 5),
    };
  };

  const sha256 = (raw: string) => createHash('sha256').update(raw).digest('hex');

  /**
   * Gives a staff row an e-mail + consent + a valid unsubscribe token hash without going
   * through the owner API (which would itself send the info mail). Returns the raw token.
   */
  const setStaffEmail = async (
    staffId: string,
    email: string,
    opts: { consent?: boolean; optOut?: boolean } = {},
  ) => {
    const raw = randomBytes(24).toString('base64url');
    await ctx.dataSource.query(
      `UPDATE staff
          SET email = $1, "emailConsentAt" = $2, "emailOptOutAt" = $3,
              "emailUnsubscribeTokenHash" = $4
        WHERE id = $5`,
      [
        email,
        opts.consent === false ? null : new Date().toISOString(),
        opts.optOut ? new Date().toISOString() : null,
        sha256(raw),
        staffId,
      ],
    );
    return raw;
  };

  const staffEmailState = async (staffId: string) => {
    const rows = await ctx.dataSource.query(
      `SELECT email, "emailConsentAt" AS consent, "emailOptOutAt" AS optout,
              "emailUnsubscribeTokenHash" AS hash
         FROM staff WHERE id = $1`,
      [staffId],
    );
    return rows[0] as {
      email: string | null;
      consent: string | null;
      optout: string | null;
      hash: string | null;
    };
  };

  const mailService = () => ctx.module.get(loadStaffMailModule().StaffMailService);

  const mailsTo = (to: string) =>
    fakeMailer.sentEmails.filter((e) => e.to.toLowerCase() === to.toLowerCase());

  const lastMailTo = (to: string) => {
    const list = mailsTo(to);
    return list[list.length - 1];
  };

  /** Decodes the `.ics` attachment of a captured e-mail. */
  const icsOf = (mail: any): string => {
    const att = (mail?.attachments ?? []).find((a: any) => String(a?.name ?? '').endsWith('.ics'));
    expect(att).toBeDefined();
    return Buffer.from(String(att.content), 'base64').toString('utf8');
  };

  const unsubTokenFrom = (mail: any): string => {
    const hay = `${mail?.headers?.['List-Unsubscribe'] ?? ''}\n${mail?.text ?? ''}\n${mail?.html ?? ''}`;
    const match = hay.match(/token=([A-Za-z0-9_-]+)/);
    expect(match).not.toBeNull();
    return (match as RegExpMatchArray)[1];
  };

  const setExpiryClock = (bookingId: string, when: Date) =>
    ctx.dataSource.query(
      'UPDATE bookings SET "createdAt" = $1, "pendingSince" = $2 WHERE id = $3',
      [when.toISOString(), when.toISOString(), bookingId],
    );

  // ── HTTP helpers ─────────────────────────────────────────────────────────

  const accept = (token: string, id: string, body?: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/bookings/${id}/accept`)
      .set('Authorization', `Bearer ${token}`)
      .send(body ?? {});

  const decline = (token: string, id: string) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/bookings/${id}/decline`)
      .set('Authorization', `Bearer ${token}`)
      .send({});

  const reassign = (token: string, id: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/bookings/${id}/staff`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Forwarded-For', nextClientIp())
      .send(body);

  const reschedule = (token: string, id: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/bookings/${id}/reschedule`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const cancel = (token: string, id: string, reason = 'Sonstiges') =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/bookings/${id}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason });

  const createStaffApi = (token: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const updateStaffApi = (token: string, staffId: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${staffId}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const listStaffApi = (token: string) =>
    request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`);

  const unsubscribeGet = (token: string, ip?: string) => {
    const req = request(ctx.app.getHttpServer()).get(
      `/api/v1/staff-email/unsubscribe?token=${encodeURIComponent(token)}`,
    );
    return ip ? req.set('X-Forwarded-For', ip) : req;
  };

  const unsubscribePost = (token: string) =>
    request(ctx.app.getHttpServer())
      .post(`/api/v1/staff-email/unsubscribe?token=${encodeURIComponent(token)}`)
      .set('X-Forwarded-For', nextClientIp());

  /** Team salon with two staff (Anna + Nala) offering the default service. */
  const salonWithTeam = async (staffNames = ['Anna', 'Nala']) => {
    const { token, user, provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    await setBuffer(provider.id, 0);
    const staff = [];
    for (const name of staffNames) {
      staff.push(await makeStaff(provider, { displayName: name, services: [services[0]] }));
    }
    const { user: clientUser, token: clientToken } = await createTestClient(ctx.dataSource);
    return { token, user, provider, services, staff, clientUser, clientToken };
  };

  /** Confirms a booking for Anna so the state-sync record exists and she was mailed. */
  const confirmedAndMailedForAnna = async () => {
    const fx = await salonWithTeam();
    const date = WED();
    const booking = await directBooking({
      providerId: fx.provider.id,
      clientId: fx.clientUser.id,
      services: [fx.services[0]],
      scheduledDate: date,
      scheduledTime: '11:00',
      staffId: fx.staff[0].id,
    });
    // Both staff can receive mail (tests 4/7 reassign to Nala); only Anna is on the booking.
    await setStaffEmail(fx.staff[0].id, 'anna@example.test');
    await setStaffEmail(fx.staff[1].id, 'nala@example.test');
    fakeMailer.clear();
    await accept(fx.token, booking.id).expect(200);
    expect(mailsTo('anna@example.test').length).toBe(1);
    return { ...fx, booking, date };
  };

  /** A second salon/staff member with e-mail + consent, for tests that need an extra one. */
  const makeStaffFailSafe = async () => {
    const { staff } = await salonWithTeam(['Anna']);
    const raw = await setStaffEmail(staff[0].id, 'anna@example.test');
    return { staffId: staff[0].id, raw };
  };

  // ══════════════════════════ 1. mailer attachments/headers ══════════════════════════

  // 1
  it('1. sendEmail passes optional attachments + headers to Brevo and leaves existing callers byte-identical', runTest(async () => {
    const mailerModule: any = require('../src/common/email/mailer');
    const fakeInstalled = mailerModule.sendEmail; // the test fake
    fakeMailer.restore(); // run the real sendEmail for this one test
    const sendSpy = jest.fn().mockResolvedValue({});
    const accessorSpy = jest
      .spyOn(BrevoClient.prototype, 'transactionalEmails', 'get')
      .mockReturnValue({ sendTransacEmail: sendSpy } as any);
    try {
      await mailerModule.sendEmail({
        to: 'a@example.test',
        subject: 'S1',
        text: 'T',
        html: '<p>H</p>',
      });
      const basePayload = sendSpy.mock.calls[0][0];
      // Additive change: the existing payload keeps exactly its five keys, nothing more.
      expect(Object.keys(basePayload).sort()).toEqual([
        'htmlContent',
        'sender',
        'subject',
        'textContent',
        'to',
      ]);
      expect(basePayload.attachment).toBeUndefined();
      expect(basePayload.headers).toBeUndefined();

      await mailerModule.sendEmail({
        to: 'b@example.test',
        subject: 'S2',
        text: 'T',
        html: '<p>H</p>',
        headers: { 'List-Unsubscribe': '<https://api.hairconnekt.de/x>' },
        attachments: [{ name: 'termin.ics', content: 'QUJD' }],
      } as any);
      const withExtras = sendSpy.mock.calls[1][0];
      expect(withExtras.attachment).toEqual([{ name: 'termin.ics', content: 'QUJD' }]);
      expect(withExtras.headers).toEqual({ 'List-Unsubscribe': '<https://api.hairconnekt.de/x>' });
    } finally {
      accessorSpy.mockRestore();
      mailerModule.sendEmail = fakeInstalled;
    }
  }));

  // ══════════════════════════════ 2. .ics builder ══════════════════════════════

  // 2
  it('2. buildIcsEvent writes a CRLF calendar: UID/DTSTAMP/DTSTART/DTEND in Berlin time, REQUEST vs CANCEL, folding, escaping', runTest(async () => {
    const { buildIcsEvent } = loadStaffMailModule();
    const stamp = Date.UTC(2026, 0, 1, 0, 0, 0);

    const winter: string = buildIcsEvent({
      bookingId: '11111111-1111-4111-8111-111111111111',
      domain: 'hairconnekt.de',
      sequence: 0,
      method: 'REQUEST',
      summary: 'Neuer Termin bei Studio HairConnekt',
      location: 'Alexanderplatz 1, 10178 Berlin',
      description: 'Standard Service 1',
      startUtcMs: berlinWallClockToUtcMs('2026-01-15', '10:00'),
      endUtcMs: berlinWallClockToUtcMs('2026-01-15', '11:00'),
      stampUtcMs: stamp,
    });

    expect(winter).toContain('BEGIN:VCALENDAR');
    expect(winter).toContain('VERSION:2.0');
    expect(winter).toContain('PRODID');
    expect(winter).toContain('METHOD:REQUEST');
    expect(winter).toContain('BEGIN:VEVENT');
    expect(winter).toContain('UID:11111111-1111-4111-8111-111111111111@hairconnekt.de');
    expect(winter).toContain('DTSTAMP:20260101T000000Z');
    // Winter = CET (UTC+1): 10:00 Berlin === 09:00Z
    expect(winter).toContain('DTSTART:20260115T090000Z');
    expect(winter).toContain('DTEND:20260115T100000Z');
    expect(winter).toContain('SEQUENCE:0');
    expect(winter).toContain('SUMMARY:Neuer Termin bei Studio HairConnekt');
    expect(winter).toContain('LOCATION:Alexanderplatz 1\\, 10178 Berlin');
    expect(winter).toContain('END:VEVENT');
    expect(winter).toContain('END:VCALENDAR');
    expect(winter).toContain('\r\n');
    expect(winter.split('\r\n').every((l) => l.length <= 75)).toBe(true);

    const summer: string = buildIcsEvent({
      bookingId: '22222222-2222-4222-8222-222222222222',
      domain: 'hairconnekt.de',
      sequence: 0,
      method: 'REQUEST',
      summary: 'Neuer Termin',
      location: 'Alexanderplatz 1, 10178 Berlin',
      startUtcMs: berlinWallClockToUtcMs('2026-07-15', '10:00'),
      endUtcMs: berlinWallClockToUtcMs('2026-07-15', '11:00'),
      stampUtcMs: stamp,
    });
    // Summer = CEST (UTC+2): 10:00 Berlin === 08:00Z
    expect(summer).toContain('DTSTART:20260715T080000Z');

    const cancelled: string = buildIcsEvent({
      bookingId: '11111111-1111-4111-8111-111111111111',
      domain: 'hairconnekt.de',
      sequence: 3,
      method: 'CANCEL',
      summary: 'Termin storniert bei Studio HairConnekt',
      location: 'Alexanderplatz 1, 10178 Berlin',
      startUtcMs: berlinWallClockToUtcMs('2026-01-15', '10:00'),
      endUtcMs: berlinWallClockToUtcMs('2026-01-15', '11:00'),
      stampUtcMs: stamp,
    });
    expect(cancelled).toContain('METHOD:CANCEL');
    expect(cancelled).toContain('STATUS:CANCELLED');
    expect(cancelled).toContain('SEQUENCE:3');

    const escaped: string = buildIcsEvent({
      bookingId: '33333333-3333-4333-8333-333333333333',
      domain: 'hairconnekt.de',
      sequence: 0,
      method: 'REQUEST',
      summary: 'Hair, Cut; Style\\Line',
      location: 'Alexanderplatz 1, 10178 Berlin',
      description: 'Zeile1\nZeile2',
      startUtcMs: berlinWallClockToUtcMs('2026-01-15', '10:00'),
      endUtcMs: berlinWallClockToUtcMs('2026-01-15', '11:00'),
      stampUtcMs: stamp,
    });
    expect(escaped).toContain('SUMMARY:Hair\\, Cut\\; Style\\\\Line');
    expect(escaped).toContain('DESCRIPTION:Zeile1\\nZeile2');

    const folded: string = buildIcsEvent({
      bookingId: '44444444-4444-4444-8444-444444444444',
      domain: 'hairconnekt.de',
      sequence: 0,
      method: 'REQUEST',
      summary: 'A'.repeat(200),
      location: 'Alexanderplatz 1, 10178 Berlin',
      startUtcMs: berlinWallClockToUtcMs('2026-01-15', '10:00'),
      endUtcMs: berlinWallClockToUtcMs('2026-01-15', '11:00'),
      stampUtcMs: stamp,
    });
    const lines = folded.split('\r\n');
    expect(lines.every((l) => Buffer.byteLength(l, 'utf8') <= 75)).toBe(true);
    const summaryStart = lines.findIndex((l) => l.startsWith('SUMMARY:'));
    expect(lines[summaryStart + 1].startsWith(' ')).toBe(true);
  }));

  // ══════════════════════════ 3–10. state-sync decision ══════════════════════════

  // 3
  it('3. accept of a team booking mails the assigned person „Neuer Termin" with an .ics REQUEST and updates the record', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '11:00',
      staffId: staff[0].id,
    });
    await setStaffEmail(staff[0].id, 'anna@example.test');
    fakeMailer.clear();

    await accept(token, booking.id).expect(200);

    const mail = lastMailTo('anna@example.test');
    expect(mail).toBeDefined();
    expect(mail.subject).toContain('Neuer Termin');
    const ics = icsOf(mail);
    expect(ics).toContain('METHOD:REQUEST');
    expect(ics).toContain(`UID:${booking.id}@`);

    const rec = await mailRecord(booking.id);
    expect(rec.sid).toBe(staff[0].id);
    expect(rec.sdate).toBe(date);
    expect(rec.stime).toBe('11:00');
  }));

  // 4
  it('4. reassigning a CONFIRMED booking mails the old person „Termin neu zugeteilt" (.ics CANCEL) and the new one „Neuer Termin"', runTest(async () => {
    setMode('on');
    const { token, booking, staff } = await confirmedAndMailedForAnna();

    fakeMailer.clear();
    await reassign(token, booking.id, { staffId: staff[1].id }).expect(200);

    const oldMail = lastMailTo('anna@example.test');
    expect(oldMail).toBeDefined();
    expect(oldMail.subject).toContain('Termin neu zugeteilt');
    const oldIcs = icsOf(oldMail);
    expect(oldIcs).toContain('METHOD:CANCEL');
    expect(oldIcs).toContain('STATUS:CANCELLED');

    const newMail = lastMailTo('nala@example.test');
    expect(newMail).toBeDefined();
    expect(newMail.subject).toContain('Neuer Termin');
    expect(icsOf(newMail)).toContain('METHOD:REQUEST');

    const rec = await mailRecord(booking.id);
    expect(rec.sid).toBe(staff[1].id);

    // and back again: Nala loses it, Anna gets it.
    fakeMailer.clear();
    await reassign(token, booking.id, { staffId: staff[0].id }).expect(200);
    // The person who loses the appointment is told it was reassigned; the new one gets it.
    expect(lastMailTo('nala@example.test').subject).toContain('Termin neu zugeteilt');
    expect(lastMailTo('anna@example.test').subject).toContain('Neuer Termin');
    expect((await mailRecord(booking.id)).sid).toBe(staff[0].id);
  }));

  // 5
  it('5. reassigning a PENDING booking sends no staff e-mail at all', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: staff[0].id,
    });
    await setStaffEmail(staff[0].id, 'anna@example.test');
    await setStaffEmail(staff[1].id, 'nala@example.test');
    fakeMailer.clear();

    await reassign(token, booking.id, { staffId: staff[1].id }).expect(200);

    expect(fakeMailer.sentEmails.length).toBe(0);
    expect((await mailRecord(booking.id)).sid).toBeNull();
  }));

  // 6
  it('6. a reschedule alone mails nothing; the following accept mails „Termin verschoben" with a higher .ics SEQUENCE', runTest(async () => {
    setMode('on');
    const { token, booking, clientToken } = await confirmedAndMailedForAnna();
    const newDate = THU();

    fakeMailer.clear();
    await reschedule(clientToken, booking.id, {
      scheduledDate: newDate,
      scheduledTime: '14:00',
    }).expect(200);
    expect(fakeMailer.sentEmails.length).toBe(0);
    // the record is kept, not cleared — that is what makes the next accept a "moved".
    expect((await mailRecord(booking.id)).sdate).toBe(booking.scheduledDate);

    await accept(token, booking.id).expect(200);
    const mail = lastMailTo('anna@example.test');
    expect(mail).toBeDefined();
    expect(mail.subject).toContain('Termin verschoben');
    const ics = icsOf(mail);
    expect(ics).toContain('METHOD:REQUEST');
    expect(ics).toContain('SEQUENCE:1');
    // DTSTART is the *new* slot (THU), not the original WED one.
    const dtStart = ics.split('\r\n').find((l) => l.startsWith('DTSTART:'));
    expect(dtStart).toBeDefined();
    expect(dtStart as string).toContain(`DTSTART:${newDate.replace(/-/g, '')}T`);

    const rec = await mailRecord(booking.id);
    expect(rec.sdate).toBe(newDate);
    expect(rec.stime).toBe('14:00');
  }));

  // 7
  it('7. reschedule + person change: old person „Termin neu zugeteilt", new person „Neuer Termin"', runTest(async () => {
    setMode('on');
    const { token, booking, staff, clientToken } = await confirmedAndMailedForAnna();

    await reschedule(clientToken, booking.id, {
      scheduledDate: THU(),
      scheduledTime: '15:00',
    }).expect(200);
    await reassign(token, booking.id, { staffId: staff[1].id }).expect(200);

    fakeMailer.clear();
    await accept(token, booking.id).expect(200);

    const oldMail = lastMailTo('anna@example.test');
    expect(oldMail).toBeDefined();
    expect(oldMail.subject).toContain('Termin neu zugeteilt');
    expect(icsOf(oldMail)).toContain('METHOD:CANCEL');

    const newMail = lastMailTo('nala@example.test');
    expect(newMail).toBeDefined();
    expect(newMail.subject).toContain('Neuer Termin');
    expect(icsOf(newMail)).toContain('METHOD:REQUEST');
  }));

  // 8
  it('8. a mailed booking that ends CANCELLED (client, owner, decline, expiry) mails „Termin storniert"; a never-mailed one mails nothing', runTest(async () => {
    setMode('on');

    // 8a — client cancel
    const a = await confirmedAndMailedForAnna();
    fakeMailer.clear();
    await cancel(a.clientToken, a.booking.id).expect(200);
    const cancelMail = lastMailTo('anna@example.test');
    expect(cancelMail).toBeDefined();
    expect(cancelMail.subject).toContain('Termin storniert');
    const cancelIcs = icsOf(cancelMail);
    expect(cancelIcs).toContain('METHOD:CANCEL');
    expect(cancelIcs).toContain('STATUS:CANCELLED');

    // 8b — owner (provider) cancel
    const b = await confirmedAndMailedForAnna();
    fakeMailer.clear();
    await cancel(b.token, b.booking.id).expect(200);
    expect(lastMailTo('anna@example.test')?.subject).toContain('Termin storniert');

    // 8c — decline (mailed, then rescheduled back to PENDING)
    const c = await confirmedAndMailedForAnna();
    await reschedule(c.clientToken, c.booking.id, {
      scheduledDate: THU(),
      scheduledTime: '16:00',
    }).expect(200);
    fakeMailer.clear();
    await decline(c.token, c.booking.id).expect(200);
    expect(lastMailTo('anna@example.test')?.subject).toContain('Termin storniert');

    // 8d — team expiry
    setMode('on');
    const scheduler = ctx.module.get(AppointmentSchedulerService);
    const d = await confirmedAndMailedForAnna();
    await reschedule(d.clientToken, d.booking.id, {
      scheduledDate: THU(),
      scheduledTime: '17:00',
    }).expect(200);
    await setExpiryClock(d.booking.id, new Date(Date.now() - 25 * 60 * 60 * 1000));
    fakeMailer.clear();
    await scheduler.autoCancelOverduePendingAppointments();
    expect((await bookingRow(d.booking.id)).status).toBe(BookingStatus.CANCELLED);
    expect(lastMailTo('anna@example.test')?.subject).toContain('Termin storniert');

    // 8e — never mailed (was never CONFIRMED) → nothing
    const e = await salonWithTeam();
    const pending = await directBooking({
      providerId: e.provider.id,
      clientId: e.clientUser.id,
      services: [e.services[0]],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      staffId: e.staff[0].id,
    });
    await setStaffEmail(e.staff[0].id, 'anna@example.test');
    await setExpiryClock(pending.id, new Date(Date.now() - 25 * 60 * 60 * 1000));
    fakeMailer.clear();
    await scheduler.autoCancelOverduePendingAppointments();
    expect((await bookingRow(pending.id)).status).toBe(BookingStatus.CANCELLED);
    expect(fakeMailer.sentEmails.length).toBe(0);
  }));

  // 9
  it('9. accepting twice sends only one „Neuer Termin"', runTest(async () => {
    setMode('on');
    const { token, booking } = await confirmedAndMailedForAnna();

    fakeMailer.clear();
    await accept(token, booking.id).expect(200);

    expect(mailsTo('anna@example.test').length).toBe(0);
  }));

  // 10
  it('10. a mailer failure never fails the booking action, and the record is not advanced', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: staff[0].id,
    });
    await setStaffEmail(staff[0].id, 'anna@example.test');
    fakeMailer.clear();

    const mailerModule: any = require('../src/common/email/mailer');
    const fakeInstalled = mailerModule.sendEmail;
    mailerModule.sendEmail = async () => {
      throw new Error('brevo down');
    };
    try {
      await accept(token, booking.id).expect(200);
    } finally {
      mailerModule.sendEmail = fakeInstalled;
    }

    expect((await bookingRow(booking.id)).status).toBe(BookingStatus.CONFIRMED);
    const rec = await mailRecord(booking.id);
    expect(rec.sid).toBeNull();
  }));

  // ══════════════════════════ 11–13. mail content ══════════════════════════

  // 11
  it('11. staff mail carries name + services + date + start–end + duration + salon address, and never phone/notes/price', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const phone = '+49 170 0000999';
    await ctx.dataSource.query('UPDATE users SET phone = $1 WHERE id = $2', [phone, clientUser.id]);
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '11:00',
      staffId: staff[0].id,
    });
    await ctx.dataSource.query('UPDATE bookings SET "clientNotes" = $1 WHERE id = $2', [
      'GEHEIME_NOTIZ',
      booking.id,
    ]);
    await setStaffEmail(staff[0].id, 'anna@example.test');
    fakeMailer.clear();

    await accept(token, booking.id).expect(200);
    const mail = lastMailTo('anna@example.test');
    const body = `${mail.text ?? ''}\n${mail.html ?? ''}`;

    expect(body).toContain('Test C.'); // client first name + last initial
    expect(body).toContain('Standard Service 1');
    expect(body).toContain(date);
    expect(body).toContain('11:00');
    expect(body).toContain('12:00'); // 60 min duration, no buffer
    expect(body).toContain('60 Min');
    expect(body).toContain('Studio HairConnekt');
    expect(body).toContain('Alexanderplatz');

    expect(body).not.toContain(phone);
    expect(body).not.toContain('GEHEIME_NOTIZ');
    expect(body).not.toContain('€');
    expect(body.toLowerCase()).not.toContain('preis');
    expect(body.toLowerCase()).not.toContain('telefon');
  }));

  // 12
  it('12. every staff mail ends with the unsubscribe link and the privacy link, and carries the one-click List-Unsubscribe headers', runTest(async () => {
    setMode('on');
    const { token, booking } = await confirmedAndMailedForAnna();

    // a second accept is a no-op and must not send a second mail
    await accept(token, booking.id).expect(200);
    expect(mailsTo('anna@example.test').length).toBe(1);

    const mail = lastMailTo('anna@example.test');
    expect(mail).toBeDefined();
    const body = `${mail.text ?? ''}\n${mail.html ?? ''}`;
    expect(body).toMatch(/token=/);
    expect(body.toLowerCase()).toMatch(/unsubscribe|abmelden|abmeld/);
    expect(body.toLowerCase()).toMatch(/datenschutz|privacy/);

    const headers = (mail as any).headers ?? {};
    expect(String(headers['List-Unsubscribe'] ?? '')).toMatch(/token=/);
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  }));

  // 13
  it('13. the HTML part uses a table layout with German copy and a plain-text part', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: staff[0].id,
    });
    await setStaffEmail(staff[0].id, 'anna@example.test');
    fakeMailer.clear();

    await accept(token, booking.id).expect(200);
    const mail = lastMailTo('anna@example.test');
    const html = mail.html ?? '';
    expect(html).toContain('<table');
    expect(html.toLowerCase()).not.toContain('display:flex');
    expect(html.toLowerCase()).not.toContain('display:flexbox');
    expect(html.toLowerCase()).not.toContain('display:grid');
    expect(html.toLowerCase()).not.toContain('display: grid');
    expect(typeof mail.text).toBe('string');
    expect((mail.text ?? '').length).toBeGreaterThan(0);
    expect(`${mail.text}\n${html}`).toMatch(/Termin/);
  }));

  // ══════════════════════ 14–17. info mail + unsubscribe ══════════════════════

  // 14
  it('14. the info mail is sent once when e-mail + consent is first saved (and on re-confirm), never on a plain edit, never for the owner', runTest(async () => {
    setMode('on');
    const { token, services } = await salonWithTeam([]);
    const schedule = weekly(MON_SAT, '10:00', '18:00');
    const ownerMail = 'inhaber@example.test';
    fakeMailer.clear();

    // owner entry may not carry an e-mail → 400, no mail
    await createStaffApi(token, {
      displayName: 'Inhaber',
      email: ownerMail,
      emailConsent: true,
      serviceIds: [services[0].id],
      schedule,
      isOwner: true,
    }).expect(400);
    expect(mailsTo(ownerMail).length).toBe(0);

    // create with e-mail + consent → exactly one info mail
    const created = await createStaffApi(token, {
      displayName: 'Anna',
      email: 'anna@example.test',
      emailConsent: true,
      serviceIds: [services[0].id],
      schedule,
    }).expect(201);
    const staffId = created.body.id;
    const infoMails = mailsTo('anna@example.test');
    expect(infoMails.length).toBe(1);
    expect(infoMails[0].subject).toContain('E-Mail');
    const infoBody = `${infoMails[0].text ?? ''}\n${infoMails[0].html ?? ''}`;
    expect(infoBody).toContain('Gespeichert sind dein Name');
    expect(infoBody.toLowerCase()).toMatch(/bestätigt|verschoben|storniert|neu zugeteilt/);

    // plain edit (name only) → no new info mail
    fakeMailer.clear();
    await updateStaffApi(token, staffId, { displayName: 'Anna B' }).expect(200);
    expect(mailsTo('anna@example.test').length).toBe(0);

    // re-confirming the same e-mail → info mail again
    await updateStaffApi(token, staffId, {
      email: 'anna@example.test',
      emailConsent: true,
    }).expect(200);
    expect(mailsTo('anna@example.test').length).toBe(1);
  }));

  // 15
  it('15. saving e-mail + consent stores only a fresh sha256 token in emailUnsubscribeTokenHash', runTest(async () => {
    setMode('on');
    const { token, services } = await salonWithTeam([]);
    const schedule = weekly(MON_SAT, '10:00', '18:00');

    const created = await createStaffApi(token, {
      displayName: 'Anna',
      email: 'anna@example.test',
      emailConsent: true,
      serviceIds: [services[0].id],
      schedule,
    }).expect(201);
    const staffId = created.body.id;

    const first = await staffEmailState(staffId);
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
    // the raw token is never stored: the hash differs from the e-mail and from any plain value
    expect(first.hash).not.toContain('anna');

    const infoMail = lastMailTo('anna@example.test');
    expect(infoMail).toBeDefined();
    const tokenInMail = unsubTokenFrom(infoMail);
    expect(sha256(tokenInMail)).toBe(first.hash);

    // re-confirming issues a fresh random token
    fakeMailer.clear();
    await updateStaffApi(token, staffId, {
      email: 'anna@example.test',
      emailConsent: true,
    }).expect(200);
    const second = await staffEmailState(staffId);
    expect(second.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(second.hash).not.toBe(first.hash);
    expect(sha256(unsubTokenFrom(lastMailTo('anna@example.test')))).toBe(second.hash);
  }));

  // 16
  it('16. GET/POST /staff-email/unsubscribe opt out, answer the same neutral German page, are idempotent, and are throttled (60 s window)', runTest(async () => {
    setMode('on');
    const { staff } = await salonWithTeam(['Anna']);
    const raw = await setStaffEmail(staff[0].id, 'anna@example.test');

    const res = await unsubscribeGet(raw).expect(200);
    expect(res.text).toContain('Termin-E-Mails');
    expect((await staffEmailState(staff[0].id)).optout).not.toBeNull();

    // idempotent
    await unsubscribeGet(raw).expect(200);

    // unknown token → same neutral page, still 200 (no enumeration)
    const unknown = await unsubscribeGet('not-a-real-token-xyz').expect(200);
    expect(unknown.text).toContain('Termin-E-Mails');

    // one-click POST
    const staff2 = await makeStaffFailSafe();
    await unsubscribePost(staff2.raw).expect(200);
    expect((await staffEmailState(staff2.staffId)).optout).not.toBeNull();

    // throttled: 30 allowed per IP in the 60 s window, the 31st is 429
    const ip = '198.51.100.250';
    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) {
      const r = await unsubscribeGet('another-unknown-token', ip);
      statuses.push(r.status);
    }
    expect(statuses.every((s) => s === 200)).toBe(true);
    const overflow = await unsubscribeGet('another-unknown-token', ip);
    expect(overflow.status).toBe(429);
  }));

  // 17
  it('17. after unsubscribing a staff member gets no further mail and the team list shows emailStatus „off"', runTest(async () => {
    setMode('on');
    const { token, booking, staff, services } = await confirmedAndMailedForAnna();
    const mail = lastMailTo('anna@example.test');
    const raw = unsubTokenFrom(mail);

    await unsubscribeGet(raw).expect(200);

    // a new booking for the same person must not mail her
    fakeMailer.clear();
    const second = await directBooking({
      providerId: booking.providerId,
      clientId: booking.clientId,
      services: [services[0]],
      scheduledDate: THU(),
      scheduledTime: '13:00',
      staffId: staff[0].id,
    });
    await accept(token, second.id).expect(200);
    expect(mailsTo('anna@example.test').length).toBe(0);

    const list = await listStaffApi(token).expect(200);
    const entry = (list.body as any[]).find((s) => s.id === staff[0].id);
    expect(entry).toBeDefined();
    expect(entry.emailStatus).toBe('off');
  }));

  // ══════════════════════════════ gating ══════════════════════════════

  it('Gating: switch off — no staff e-mail is sent', runTest(async () => {
    const { provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: staff[0].id,
      status: BookingStatus.CONFIRMED,
    });
    await setStaffEmail(staff[0].id, 'anna@example.test');
    fakeMailer.clear();
    setMode('off');

    await mailService().onBookingStateChanged(booking.id);

    expect(fakeMailer.sentEmails.length).toBe(0);
  }));

  it('Gating: classic (non team) provider — no staff e-mail', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER },
    });
    const { user: clientUser } = await createTestClient(ctx.dataSource);
    const staff = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: staff.id,
      status: BookingStatus.CONFIRMED,
    });
    await setStaffEmail(staff.id, 'anna@example.test');
    fakeMailer.clear();

    await mailService().onBookingStateChanged(booking.id);

    expect(fakeMailer.sentEmails.length).toBe(0);
  }));

  it('Gating: the owner entry — no staff e-mail', runTest(async () => {
    setMode('on');
    const { provider, services, clientUser } = await salonWithTeam([]);
    const owner = await makeStaff(provider, {
      displayName: 'Inhaberin',
      services: [services[0]],
      isOwner: true,
    });
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: owner.id,
      status: BookingStatus.CONFIRMED,
    });
    await setStaffEmail(owner.id, 'inhaber@example.test');
    fakeMailer.clear();

    await mailService().onBookingStateChanged(booking.id);

    expect(fakeMailer.sentEmails.length).toBe(0);
  }));

  it('Gating: no e-mail address — no staff e-mail', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: staff[0].id,
      status: BookingStatus.CONFIRMED,
    });
    fakeMailer.clear();

    await mailService().onBookingStateChanged(booking.id);

    expect(fakeMailer.sentEmails.length).toBe(0);
  }));

  it('Gating: no consent timestamp — no staff e-mail', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: staff[0].id,
      status: BookingStatus.CONFIRMED,
    });
    await setStaffEmail(staff[0].id, 'anna@example.test', { consent: false });
    fakeMailer.clear();

    await mailService().onBookingStateChanged(booking.id);

    expect(fakeMailer.sentEmails.length).toBe(0);
  }));

  it('Gating: opted out — no staff e-mail', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: staff[0].id,
      status: BookingStatus.CONFIRMED,
    });
    await setStaffEmail(staff[0].id, 'anna@example.test', { optOut: true });
    fakeMailer.clear();

    await mailService().onBookingStateChanged(booking.id);

    expect(fakeMailer.sentEmails.length).toBe(0);
  }));
});
