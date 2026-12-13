import { OnApplicationShutdown } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';

/**
 * HAI-22 / BUG-107 review — Problem 1.
 *
 * `@nestjs/throttler` 6.5.0 ships `ThrottlerStorageService`, which schedules one
 * `setTimeout` per hit and, in `resetBlockdRequest`, calls
 * `clearExpirationTimes(throttlerName)`. That helper clears the pending expiry
 * timers of EVERY key of that throttler name, so as soon as one key's block ends
 * all other keys stop expiring entirely: their counters only grow and eventually
 * answer 429 for requests that are well inside their own window. The library also
 * never deletes old keys, so the map grows until the process restarts.
 *
 * This storage replaces the timers with a fixed window per key: no timer per hit,
 * one key never touches another, and a single 60 s cleanup removes keys whose
 * window and block have both ended.
 */
interface FixedWindowRecord {
  hits: number;
  windowEndsAt: number;
  blockedUntil: number;
}

/**
 * The library's `ThrottlerStorage.increment` returns a `ThrottlerStorageRecord`,
 * but that interface is not re-exported from the package root (`@nestjs/throttler`
 * only exports `throttler-storage.interface`, not `throttler-storage-record.interface`).
 * Declaring the identical shape locally keeps the return type structural-compatible.
 */
interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

const CLEANUP_INTERVAL_MS = 60_000;

export class FixedWindowThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly storage = new Map<string, FixedWindowRecord>();
  private readonly cleanupTimer: ReturnType<typeof setInterval>;

  /**
   * `clock` is injectable so tests can drive the window without waiting. The
   * default reads `Date.now()` at call time (not a captured reference), so a
   * `Date.now` stub still affects this storage.
   */
  constructor(private readonly clock: () => number = () => Date.now()) {
    this.cleanupTimer = setInterval(() => this.cleanup(), CLEANUP_INTERVAL_MS);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    _throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const now = this.clock();

    let record = this.storage.get(key);
    if (!record) {
      record = { hits: 0, windowEndsAt: now + ttl, blockedUntil: 0 };
      this.storage.set(key, record);
    }

    if (now >= record.windowEndsAt) {
      record.hits = 0;
      record.windowEndsAt = now + ttl;
    }

    if (record.blockedUntil > 0) {
      if (now < record.blockedUntil) {
        return {
          totalHits: record.hits,
          timeToExpire: this.toSeconds(record.windowEndsAt - now),
          isBlocked: true,
          timeToBlockExpire: this.toSeconds(record.blockedUntil - now),
        };
      }
      // The block has ended: unblock, start a fresh window and count this hit.
      record.blockedUntil = 0;
      record.hits = 0;
      record.windowEndsAt = now + ttl;
    }

    record.hits += 1;
    if (record.hits > limit) {
      record.blockedUntil = now + blockDuration;
    }

    return {
      totalHits: record.hits,
      timeToExpire: this.toSeconds(record.windowEndsAt - now),
      isBlocked: record.blockedUntil > 0,
      timeToBlockExpire: record.blockedUntil > 0 ? this.toSeconds(record.blockedUntil - now) : 0,
    };
  }

  onApplicationShutdown(): void {
    clearInterval(this.cleanupTimer);
  }

  private cleanup(): void {
    const now = this.clock();
    for (const [key, record] of this.storage) {
      const windowEnded = now >= record.windowEndsAt;
      const blockEnded = record.blockedUntil === 0 || now >= record.blockedUntil;
      if (windowEnded && blockEnded) {
        this.storage.delete(key);
      }
    }
  }

  /** Seconds, rounded up — the unit the library's `increment` returns. */
  private toSeconds(milliseconds: number): number {
    return Math.ceil(milliseconds / 1000);
  }
}
