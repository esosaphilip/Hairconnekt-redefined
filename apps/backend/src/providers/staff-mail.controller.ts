import { Controller, Get, Header, HttpCode, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { StaffMailService } from './staff-mail.service';

/** Neutral page for every request — the same for a valid, an unknown or a missing token. */
const UNSUBSCRIBE_PAGE = `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Abmelden</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:40px;font-family:Arial,sans-serif;color:#111827;background-color:#f9fafb;">
  <h1 style="font-size:20px;">Abgemeldet</h1>
  <p style="font-size:14px;color:#374151;">Du bekommst keine Termin-E-Mails mehr.</p>
  <p style="font-size:12px;color:#6b7280;">Falls du dich wieder anmelden möchtest, frag bitte im Salon nach der erneuten E-Mail-Einwilligung.</p>
</body></html>`;

/**
 * HAI-18 §3.4: public, throttled per client IP like the invitations. `GET` (from the mail
 * link) and `POST` (RFC 8058 one-click, wired via the `List-Unsubscribe-Post` header) both
 * opt the team member out and answer the same neutral German page — no token enumeration.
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
  async unsubscribeGet(@Query('token') token?: string): Promise<string> {
    await this.staffMailService.unsubscribe(token ?? '');
    return UNSUBSCRIBE_PAGE;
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
