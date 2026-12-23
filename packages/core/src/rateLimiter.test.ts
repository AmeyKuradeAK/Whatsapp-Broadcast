import { describe, expect, it } from 'vitest';
import { createManualClock } from './clock.ts';
import {
  backoffSeconds,
  createSeededRandom,
  inSendWindow,
  nextWindowStart,
  PER_RECIPIENT_MIN_INTERVAL_SECONDS,
  recipientWaitSeconds,
  resolveTimeZone,
  TokenBucket,
} from './rateLimiter.ts';

const T0 = new Date('2026-06-01T12:00:00.000Z');

/** A June 2026 UTC instant. Matches the Python tests' utc(hour, minute, day). */
function utc(hour: number, minute = 0, day = 1): Date {
  return new Date(Date.UTC(2026, 5, day, hour, minute));
}

describe('TokenBucket', () => {
  it('allows a burst, then paces', () => {
    const clock = createManualClock(T0);
    const bucket = new TokenBucket({ ratePerSecond: 2, capacity: 2, clock: clock.now });
    expect(bucket.tryAcquire()).toBe(0);
    expect(bucket.tryAcquire()).toBe(0);
    expect(bucket.tryAcquire()).toBeCloseTo(0.5, 10);
    clock.advanceMs(500);
    expect(bucket.tryAcquire()).toBe(0);
    expect(bucket.tryAcquire()).toBeGreaterThan(0);
  });

  it('never refills above capacity', () => {
    const clock = createManualClock(T0);
    const bucket = new TokenBucket({ ratePerSecond: 5, capacity: 3, clock: clock.now });
    clock.advanceMs(3_600_000);
    let taken = 0;
    for (let i = 0; i < 10; i += 1) {
      if (bucket.tryAcquire() === 0) {
        taken += 1;
      }
    }
    expect(taken).toBe(3);
  });

  it('defaults the capacity to the rate when it is at least 1', () => {
    expect(new TokenBucket({ ratePerSecond: 5 }).capacity).toBe(5);
    expect(new TokenBucket({ ratePerSecond: 0.5 }).capacity).toBe(1);
  });

  it('rejects a non-positive rate', () => {
    expect(() => new TokenBucket({ ratePerSecond: 0 })).toThrow(RangeError);
    expect(() => new TokenBucket({ ratePerSecond: Number.NaN })).toThrow(RangeError);
  });
});

describe('backoffSeconds', () => {
  it('is 4 to the power of the attempt, with jitter, capped at 3600 s', () => {
    expect(backoffSeconds(1, { random: () => 0 })).toBe(4);
    expect(backoffSeconds(2, { random: () => 0 })).toBe(16);
    expect(backoffSeconds(3, { random: () => 1 })).toBeCloseTo(96, 10);
    expect(backoffSeconds(20, { random: () => 1 })).toBe(3600);
  });

  it('adds jitter between 0 and 50 percent', () => {
    const random = createSeededRandom(42);
    const samples = Array.from({ length: 20 }, () => backoffSeconds(2, { random }));
    expect(new Set(samples).size).toBeGreaterThan(1);
    for (const value of samples) {
      expect(value).toBeGreaterThanOrEqual(16);
      expect(value).toBeLessThan(24);
    }
  });

  it('treats a negative attempt as zero', () => {
    expect(backoffSeconds(-3, { random: () => 0 })).toBe(1);
  });
});

describe('createSeededRandom', () => {
  it('repeats for the same seed and stays in [0, 1)', () => {
    const first = createSeededRandom(7);
    const second = createSeededRandom(7);
    for (let i = 0; i < 50; i += 1) {
      const value = first();
      expect(value).toBe(second());
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe('recipientWaitSeconds (per-recipient pacing)', () => {
  it('is six seconds by default', () => {
    expect(PER_RECIPIENT_MIN_INTERVAL_SECONDS).toBe(6);
  });

  it('waits for the rest of the interval', () => {
    expect(recipientWaitSeconds(null, T0)).toBe(0);
    expect(recipientWaitSeconds(new Date(T0.getTime() - 2000), T0)).toBeCloseTo(4, 10);
    expect(recipientWaitSeconds(new Date(T0.getTime() - 6000), T0)).toBe(0);
    expect(recipientWaitSeconds(new Date(T0.getTime() - 1000), T0, 10)).toBeCloseTo(9, 10);
  });
});

describe('send window in Asia/Kolkata (09:00 to 21:00)', () => {
  it('is judged in the recipient time zone', () => {
    // 12:00 UTC is 17:30 in Kolkata and 08:00 in New York.
    expect(inSendWindow(utc(12), { timeZone: 'Asia/Kolkata' })).toBe(true);
    expect(inSendWindow(utc(12), { timeZone: 'America/New_York' })).toBe(false);
    expect(inSendWindow(utc(13), { timeZone: 'America/New_York' })).toBe(true);
  });

  it('has exact edges', () => {
    // 03:30 UTC is 09:00 in Kolkata. IST has no daylight saving time.
    expect(inSendWindow(utc(3, 30), { timeZone: 'Asia/Kolkata' })).toBe(true);
    expect(inSendWindow(utc(3, 29), { timeZone: 'Asia/Kolkata' })).toBe(false);
    // 15:30 UTC is 21:00 in Kolkata, which is outside.
    expect(inSendWindow(utc(15, 30), { timeZone: 'Asia/Kolkata' })).toBe(false);
    expect(inSendWindow(utc(15, 29), { timeZone: 'Asia/Kolkata' })).toBe(true);
  });

  it('treats local midnight as outside the day window', () => {
    // 18:30 UTC is 00:00 in Kolkata.
    expect(inSendWindow(utc(18, 30))).toBe(false);
    expect(inSendWindow(utc(18, 30), { startHour: 22, endHour: 6, timeZone: 'Asia/Kolkata' })).toBe(
      true,
    );
  });

  it('falls back to the default zone for an unknown name', () => {
    expect(inSendWindow(utc(12), { timeZone: 'Nowhere/Land' })).toBe(true);
    expect(inSendWindow(utc(12), { timeZone: null })).toBe(true);
    expect(resolveTimeZone('Nowhere/Land')).toBe('Asia/Kolkata');
  });

  it('starts the next window at 09:00 the next morning', () => {
    // 16:00 UTC is 21:30 in Kolkata: next start is 03:30 UTC the next day.
    expect(nextWindowStart(utc(16), { timeZone: 'Asia/Kolkata' })).toEqual(utc(3, 30, 2));
    // 01:00 UTC is 06:30 in Kolkata: the same day at 03:30 UTC.
    expect(nextWindowStart(utc(1), { timeZone: 'Asia/Kolkata' })).toEqual(utc(3, 30));
    // Inside the window the answer is now.
    expect(nextWindowStart(utc(12), { timeZone: 'Asia/Kolkata' })).toEqual(utc(12));
  });

  it('rolls over the month end', () => {
    // 30 June 22:00 IST is 16:30 UTC.
    const start = nextWindowStart(new Date(Date.UTC(2026, 5, 30, 16, 30)));
    expect(start).toEqual(new Date(Date.UTC(2026, 6, 1, 3, 30)));
  });

  it('handles a zone with daylight saving time', () => {
    // 12:00 UTC is 08:00 in New York (EDT). The window opens at 09:00 EDT, 13:00 UTC.
    expect(nextWindowStart(utc(12), { timeZone: 'America/New_York' })).toEqual(utc(13));
  });
});

describe('overnight and unrestricted windows', () => {
  it('handles a window that crosses midnight', () => {
    const window = { timeZone: 'UTC', startHour: 22, endHour: 6 };
    expect(inSendWindow(utc(23), window)).toBe(true);
    expect(inSendWindow(utc(5), window)).toBe(true);
    expect(inSendWindow(utc(12), window)).toBe(false);
    expect(nextWindowStart(utc(12), window)).toEqual(utc(22));
  });

  it('is unrestricted when start equals end', () => {
    expect(inSendWindow(utc(3), { timeZone: 'UTC', startHour: 0, endHour: 0 })).toBe(true);
  });
});
