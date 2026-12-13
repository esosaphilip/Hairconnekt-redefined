import { Injectable, ExecutionContext } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail, ThrottlerRequest } from '@nestjs/throttler';

/**
 * HAI-22 / BUG-107 review — Problem 2. Handles only the `user` throttler and
 * lets `ip`/`admin` pass through untouched, so this guard no longer shares a
 * counter with the global IP guard (see `IpThrottlerGuard`).
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected async handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    if (requestProps.throttler.name !== 'user') {
      return true;
    }
    return super.handleRequest(requestProps);
  }

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const userId = req?.user?.id;
    if (typeof userId === 'string' && userId.length > 0) return userId;
    return super.getTracker(req);
  }

  protected async getErrorMessage(
    _context: ExecutionContext,
    _throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<string> {
    return 'Du hast es zu oft versucht. Bitte versuche es später erneut.';
  }
}
