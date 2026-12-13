import { Injectable, ExecutionContext } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail, ThrottlerRequest } from '@nestjs/throttler';

/**
 * HAI-22 / BUG-107 review — Problem 2.
 *
 * `ThrottlerGuard.canActivate` loops over every throttler registered in
 * `ThrottlerModule.forRoot`. BUG-107 registered a single unnamed (`default`)
 * throttler, so this global guard applied the IP limit to `default` for every
 * route, and any `@UseGuards(UserThrottlerGuard)` route then re-applied the same
 * `default` key under a different tracker — the two guards fought over one
 * counter. We now register three named throttlers (`ip`, `user`, `admin`) and
 * each guard handles only its own: this one handles `ip` and lets the others pass.
 */
@Injectable()
export class IpThrottlerGuard extends ThrottlerGuard {
  protected async handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    if (requestProps.throttler.name !== 'ip') {
      return true;
    }
    return super.handleRequest(requestProps);
  }

  protected async getErrorMessage(
    _context: ExecutionContext,
    _throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<string> {
    return 'Zu viele Anfragen. Bitte versuche es später erneut.';
  }
}

