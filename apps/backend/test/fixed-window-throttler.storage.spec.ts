import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { FixedWindowThrottlerStorage } from '../src/common/throttle/fixed-window-throttler.storage';

/**
 * HAI-22 / BUG-107 review — Problem 1.
 *
 * `@nestjs/throttler` 6.5.0's `ThrottlerStorageService` schedules one `setTimeout`
 * per hit and, when a key's block ends, calls `clearExpirationTimes(name)`, which
 * clears the pending expiry timers of EVERY key of that throttler name. The same
 * scenario below is run twice: once against the library storage (it pins the
 * defect — key B's earlier hit never expires, so `totalHits` becomes 2) and once
 * against `FixedWindowThrottlerStorage` (key B starts a fresh window, `totalHits`
 * 1). Test-first the library run asserted the correct value 1 and was red; it is
 * committed as the characterisation above so the suite stays green.
 */

const TTL = 5_000;
const BLOCK = 1_000;

interface ScenarioResult {
  blockedA: ThrottlerStorageRecordShape;
  unblockedA: ThrottlerStorageRecordShape;
  b: ThrottlerStorageRecordShape;
}

interface ThrottlerStorageRecordShape {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

/**
 * key A goes over its limit and gets blocked; key B is hit once well inside its
 * window; A's block ends and A is touched; then key B's window passes and B is hit
 * again. With correct per-key expiry that last hit is the first of a fresh window
 * (`totalHits` 1).
 */
async function runKeyIsolationScenario(
  storage: ThrottlerStorage,
  tick: (milliseconds: number) => void,
): Promise<ScenarioResult> {
  await storage.increment('key-a', TTL, 1, BLOCK, 'ip');
  const blockedA = await storage.increment('key-a', TTL, 1, BLOCK, 'ip');

  await storage.increment('key-b', TTL, 10, BLOCK, 'ip');

  tick(BLOCK + 1);
  const unblockedA = await storage.increment('key-a', TTL, 1, BLOCK, 'ip');

  tick(TTL - BLOCK);
  const b = await storage.increment('key-b', TTL, 10, BLOCK, 'ip');

  return { blockedA, unblockedA, b };
}

describe('FixedWindowThrottlerStorage', () => {
  describe('the library storage it replaces (regression)', () => {
    beforeEach(() => {
      jest.useFakeTimers({ now: 1_000_000 });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('leaks key B hits once key A’s block ends (the defect we work around)', async () => {
      const { blockedA, unblockedA, b } = await runKeyIsolationScenario(
        new ThrottlerStorageService(),
        (milliseconds) => {
          jest.advanceTimersByTime(milliseconds);
        },
      );

      expect(blockedA.isBlocked).toBe(true);
      expect(unblockedA.isBlocked).toBe(false);
      // Correct is 1 (key B should start a fresh window — see the test below
      // against our storage). The library answers 2: when key A's block ended,
      // `resetBlockdRequest` cleared key B's expiry timer, so key B's earlier hit
      // never expired. This pins the 6.5.0 defect so a future upgrade that fixes
      // it fails here and lets us delete the workaround.
      expect(b.totalHits).toBe(2);
    });
  });

  describe('our fixed-window storage', () => {
    const created: FixedWindowThrottlerStorage[] = [];

    const makeStorage = (clock?: () => number): FixedWindowThrottlerStorage => {
      const storage = new FixedWindowThrottlerStorage(clock);
      created.push(storage);
      return storage;
    };

    afterEach(() => {
      created.splice(0).forEach((storage) => storage.onApplicationShutdown());
      jest.useRealTimers();
    });

    it('keeps key B’s expiry independent of key A’s block', async () => {
      let now = 1_000_000;
      const storage = makeStorage(() => now);

      const { blockedA, unblockedA, b } = await runKeyIsolationScenario(storage, (milliseconds) => {
        now += milliseconds;
      });

      expect(blockedA.isBlocked).toBe(true);
      expect(unblockedA.isBlocked).toBe(false);
      expect(b.totalHits).toBe(1);
      expect(b.isBlocked).toBe(false);
    });

    it('starts a new window once the ttl has passed', async () => {
      let now = 10_000;
      const storage = makeStorage(() => now);

      await storage.increment('k', 1_000, 5, 1_000, 'ip');
      await storage.increment('k', 1_000, 5, 1_000, 'ip');
      const before = await storage.increment('k', 1_000, 5, 1_000, 'ip');
      expect(before.totalHits).toBe(3);

      now += 1_000;
      const after = await storage.increment('k', 1_000, 5, 1_000, 'ip');
      expect(after.totalHits).toBe(1);
      expect(after.isBlocked).toBe(false);
    });

    it('blocks for the whole block duration, then releases the key', async () => {
      let now = 0;
      const storage = makeStorage(() => now);

      await storage.increment('k', 60_000, 2, 1_000, 'ip');
      await storage.increment('k', 60_000, 2, 1_000, 'ip');
      const blocked = await storage.increment('k', 60_000, 2, 1_000, 'ip');
      expect(blocked.isBlocked).toBe(true);

      now += 999;
      const stillBlocked = await storage.increment('k', 60_000, 2, 1_000, 'ip');
      expect(stillBlocked.isBlocked).toBe(true);
      // A request inside the block is not counted again.
      expect(stillBlocked.totalHits).toBe(blocked.totalHits);

      now += 1;
      const released = await storage.increment('k', 60_000, 2, 1_000, 'ip');
      expect(released.isBlocked).toBe(false);
      expect(released.totalHits).toBe(1);
    });

    it('does not let a blocked key touch another key', async () => {
      let now = 0;
      const storage = makeStorage(() => now);

      await storage.increment('a', 1_000, 1, 5_000, 'ip');
      const blockedA = await storage.increment('a', 1_000, 1, 5_000, 'ip');
      expect(blockedA.isBlocked).toBe(true);

      const first = await storage.increment('b', 1_000, 1, 5_000, 'ip');
      expect(first.totalHits).toBe(1);
      expect(first.isBlocked).toBe(false);

      // key b's window ends while key a is still blocked; key b resets normally.
      now += 1_000;
      const second = await storage.increment('b', 1_000, 1, 5_000, 'ip');
      expect(second.totalHits).toBe(1);
      expect(second.isBlocked).toBe(false);
    });

    it('reads time from the injected clock, not the wall clock', async () => {
      let now = 42;
      const storage = makeStorage(() => now);

      const first = await storage.increment('k', 1_000, 1, 1_000, 'ip');
      expect(first.totalHits).toBe(1);

      const second = await storage.increment('k', 1_000, 1, 1_000, 'ip');
      expect(second.isBlocked).toBe(true);

      now = 42 + 1_000;
      const third = await storage.increment('k', 1_000, 1, 1_000, 'ip');
      expect(third.isBlocked).toBe(false);
      expect(third.totalHits).toBe(1);
    });

    it('cleanup removes keys whose window and block have both ended, and keeps active ones', async () => {
      jest.useFakeTimers({ now: 1_000_000 });
      const storage = makeStorage();

      // window ends after 1 s, never blocked → must be removed by the cleanup.
      await storage.increment('stale', 1_000, 5, 1_000, 'ip');
      // still blocked far beyond the cleanup run → must be kept.
      await storage.increment('blocked', 1_000, 0, 120_000, 'ip');

      jest.advanceTimersByTime(61_000);

      const internal = storage as unknown as { storage: Map<string, unknown> };
      expect(internal.storage.has('stale')).toBe(false);
      expect(internal.storage.has('blocked')).toBe(true);
    });
  });
});
