import { Controller, Get, Header, HttpCode, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { StaffMailService } from './staff-mail.service';

/**
 * HAI-19 Fix 2: a GET must not unsubscribe — mail scanners and link previews open links.
 * It only asks for confirmation; the form posts back to the same URL (token in the query).
 */
const CONFIRM_PAGE = `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Abmelden</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:40px;font-family:Arial,sans-serif;color:#111827;background-color:#f9fafb;">
  <h1 style="font-size:20px;">Keine Termin-E-Mails mehr erhalten?</h1>
  <p style="font-size:14px;color:#374151;">Klicke auf „Abmelden“, um keine Termin-E-Mails mehr zu bekommen.</p>
  <form method="post">
    <button type="submit" style="padding:10px 18px;font-size:14px;color:#ffffff;background-color:#111827;border:0;border-radius:6px;cursor:pointer;">Abmelden</button>
  </form>
</body></html>`;

/** Neutral page for every POST — the same for a valid, an unknown or a missing token. */
const UNSUBSCRIBE_PAGE = `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Abmelden</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:40px;font-family:Arial,sans-serif;color:#111827;background-color:#f9fafb;">
  <h1 style="font-size:20px;">Abgemeldet</h1>
  <p style="font-size:14px;color:#374151;">Du bekommst keine Termin-E-Mails mehr.</p>
  <p style="font-size:12px;color:#6b7280;">Falls du dich wieder anmelden möchtest, frag bitte im Salon nach der erneuten E-Mail-Einwilligung.</p>
</body></html>`;

/**
 * HAI-18 §3.4 / HAI-19 Fix 2: public, throttled per client IP like the invitations.
 * `GET` (the mail link) only shows the confirm form; `POST` (form button and the RFC 8058
 * one-click wired via the `List-Unsubscribe-Post` header) opts the team member out and
 * answers the same neutral German page — no token enumeration.
 *
 * `@Throttle` sets the 60 s IP window; the app-wide `ThrottlerGuard` (`APP_GUARD`) already
 * throttles by IP, so the route must NOT stack a second IP guard. Two IP guards share the
 * same storage key (controller + handler + `default` + ip) and would count every call twice,
 * halving the effective limit.
 */
@Controller('staff-email')
export class StaffMailController {
  constructor(private readonly staffMailService: StaffMailService) {}

  @Get('unsubscribe')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Header('Content-Type', 'text/html; charset=utf-8')
  async unsubscribeGet(): Promise<string> {
    return CONFIRM_PAGE;
  }

  @Post('unsubscribe')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Header('Content-Type', 'text/html; charset=utf-8')
  async unsubscribePost(@Query('token') token?: string): Promise<string> {
    await this.staffMailService.unsubscribe(token ?? '');
    return UNSUBSCRIBE_PAGE;
  }
}
