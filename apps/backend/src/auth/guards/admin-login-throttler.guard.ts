import { Injectable, ExecutionContext } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail, ThrottlerRequest } from '@nestjs/throttler';

/**
 * HAI-22 / BUG-107 review — Problem 2. Handles only the `admin` throttler and
 * lets `ip`/`user` pass through untouched (see `IpThrottlerGuard`).
 */
@Injectable()
export class AdminLoginThrottlerGuard extends ThrottlerGuard {
  protected async handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    if (requestProps.throttler.name !== 'admin') {
      return true;
    }
    return super.handleRequest(requestProps);
  }

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const rawIdentifier = req?.body?.identifier;
    const normalizedIdentifier =
      typeof rawIdentifier === 'string' && rawIdentifier.trim() !== ''
        ? rawIdentifier.trim().toLowerCase()
        : null;

    if (normalizedIdentifier) {
      return `admin:${normalizedIdentifier}`;
    }

    return `admin-ip:${await super.getTracker(req)}`;
  }

  protected async getErrorMessage(
    _context: ExecutionContext,
    _throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<string> {
    return 'Zu viele Admin-Anmeldeversuche. Bitte versuche es später erneut.';
  }
}
