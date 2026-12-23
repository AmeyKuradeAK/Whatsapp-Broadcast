// Rate limiting math for outbound template sends. Port of the pure parts of
// app/services/rate_limiter.py. Every function takes the time as an argument or a
// Clock, so tests need no real waiting.
//
// The daily unique-recipient budget reads the database, so it lives in
// packages/services (budget.ts), not here.
//
// Send window policy: the utility sends ignore the window. Marketing waits for it.

import { type Clock, systemClock } from './clock.ts';

export const PER_RECIPIENT_MIN_INTERVAL_SECONDS = 6;
export const MAX_BACKOFF_SECONDS = 3600;

export interface SendWindow {
  readonly timeZone: string;
  readonly startHour: number;
  readonly endHour: number;
}

/** Default daily send window: 09:00 to 21:00 in India. */
export const DEFAULT_SEND_WINDOW: SendWindow = {
  timeZone: 'Asia/Kolkata',
  startHour: 9,
  endHour: 21,
};

/** Optional overrides. Missing or null values use DEFAULT_SEND_WINDOW. */
export interface WindowOverrides {
  readonly timeZone?: string | null;
  readonly startHour?: number | null;
  readonly endHour?: number | null;
}

/** A token bucket that refills `ratePerSecond` tokens per second. */
export class TokenBucket {
  readonly rate: number;
  readonly capacity: number;
  private readonly clock: Clock;
  private tokens: number;
  private updatedMs: number;

  constructor(options: { ratePerSecond: number; capacity?: number; clock?: Clock }) {
    if (!(options.ratePerSecond > 0)) {
      throw new RangeError('ratePerSecond must be positive');
    }
    this.rate = options.ratePerSecond;
    this.capacity = options.capacity ? options.capacity : Math.max(1, this.rate);
    this.clock = options.clock ?? systemClock;
    this.tokens = this.capacity;
    this.updatedMs = this.clock().getTime();
  }

  private refill(): void {
    const nowMs = this.clock().getTime();
    const elapsedSeconds = Math.max(0, (nowMs - this.updatedMs) / 1000);
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSeconds * this.rate);
    this.updatedMs = nowMs;
  }

  /** Take one token. Returns 0 on success, otherwise the seconds to wait. */
  tryAcquire(): number {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0;
    }
    return (1 - this.tokens) / this.rate;
  }
}

/**
 * Retry delay of `base ** attempt` seconds plus up to 50 % random jitter, capped.
 * `attempt` is the number of attempts already made (1 for the first retry). Pass
 * `random` from createSeededRandom in tests.
 */
export function backoffSeconds(
  attempt: number,
  options: { base?: number; cap?: number; random?: () => number } = {},
): number {
  const base = options.base ?? 4;
  const cap = options.cap ?? MAX_BACKOFF_SECONDS;
  const random = options.random ?? Math.random;
  const delay = base ** Math.max(attempt, 0);
  return Math.min(delay * (1 + 0.5 * random()), cap);
}

/** A deterministic [0, 1) generator (mulberry32) for repeatable jitter. */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seconds to wait before this recipient may be messaged again (0 if none). */
export function recipientWaitSeconds(
  lastOutboundAt: Date | null | undefined,
  now: Date,
  minIntervalSeconds: number = PER_RECIPIENT_MIN_INTERVAL_SECONDS,
): number {
  if (lastOutboundAt === null || lastOutboundAt === undefined) {
    return 0;
  }
  const elapsedSeconds = (now.getTime() - lastOutboundAt.getTime()) / 1000;
  return Math.max(0, minIntervalSeconds - elapsedSeconds);
}

function isValidZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** The zone name to use: the given one, else the default, else UTC. */
export function resolveTimeZone(name: string | null | undefined): string {
  for (const candidate of [name, DEFAULT_SEND_WINDOW.timeZone]) {
    if (candidate && isValidZone(candidate)) {
      return candidate;
    }
  }
  return 'UTC';
}

function resolveWindow(options: WindowOverrides): SendWindow {
  return {
    timeZone: resolveTimeZone(options.timeZone),
    startHour: options.startHour ?? DEFAULT_SEND_WINDOW.startHour,
    endHour: options.endHour ?? DEFAULT_SEND_WINDOW.endHour,
  };
}

interface LocalParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function localParts(instant: Date, timeZone: string): LocalParts {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  const values = new Map<string, number>();
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== 'literal') {
      values.set(part.type, Number(part.value));
    }
  }
  return {
    year: values.get('year') ?? 0,
    month: values.get('month') ?? 1,
    day: values.get('day') ?? 1,
    hour: values.get('hour') ?? 0,
    minute: values.get('minute') ?? 0,
    second: values.get('second') ?? 0,
  };
}

/** Offset of the zone from UTC at `instant`, in milliseconds. */
function offsetMs(timeZone: string, instant: Date): number {
  const p = localParts(instant, timeZone);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wallAsUtc - (instant.getTime() - instant.getUTCMilliseconds());
}

/**
 * True if `now` falls inside the daily window in the given time zone. The window is
 * [startHour, endHour) in local hours. start > end means the window crosses
 * midnight. start == end means no restriction.
 */
export function inSendWindow(now: Date, options: WindowOverrides = {}): boolean {
  const window = resolveWindow(options);
  if (window.startHour === window.endHour) {
    return true;
  }
  const hour = localParts(now, window.timeZone).hour;
  if (window.startHour < window.endHour) {
    return window.startHour <= hour && hour < window.endHour;
  }
  return hour >= window.startHour || hour < window.endHour;
}

/** The first instant at or after `now` that is inside the window. */
export function nextWindowStart(now: Date, options: WindowOverrides = {}): Date {
  if (inSendWindow(now, options)) {
    return now;
  }
  const window = resolveWindow(options);
  const local = localParts(now, window.timeZone);
  const wallNow =
    Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) +
    now.getUTCMilliseconds();
  let wallTarget = Date.UTC(local.year, local.month - 1, local.day, window.startHour);
  if (wallTarget <= wallNow) {
    wallTarget = Date.UTC(local.year, local.month - 1, local.day + 1, window.startHour);
  }
  const firstGuess = wallTarget - offsetMs(window.timeZone, now);
  const result = wallTarget - offsetMs(window.timeZone, new Date(firstGuess));
  return new Date(result);
}
