// Capacity accounting. The SDK reports consumed units per call when ReturnConsumedCapacity is set;
// the in-memory engine estimates them with the same rules. This module sums them, tallies them
// per operation, and offers an in-process write limiter for the worker.
//
// Estimator (documented, plan U15): a write costs 1 WU per 1 KB of item size (rounded up, at
// least 1). A read costs 1 RCU per 4 KB (rounded up, at least 1) for a strongly consistent read,
// and half of that for an eventually consistent one. Item size is the UTF-8 length of the JSON.

import type { DataClient } from './dataClient.ts';

export const WRITE_UNIT_BYTES = 1024;
export const READ_UNIT_BYTES = 4096;

export function itemBytes(item: unknown): number {
  return Buffer.byteLength(JSON.stringify(item ?? {}), 'utf8');
}

export function writeUnits(bytes: number): number {
  return Math.max(1, Math.ceil(bytes / WRITE_UNIT_BYTES));
}

export function readUnits(bytes: number, consistent: boolean): number {
  const strong = Math.max(1, Math.ceil(bytes / READ_UNIT_BYTES));
  return consistent ? strong : strong / 2;
}

export interface CapacityTracker {
  record(operation: string, units: number): void;
  total(): number;
  byOperation(): Record<string, number>;
}

export function createCapacityTracker(): CapacityTracker {
  const tally = new Map<string, number>();
  return {
    record(operation, units) {
      tally.set(operation, (tally.get(operation) ?? 0) + units);
    },
    total() {
      let sum = 0;
      for (const value of tally.values()) sum += value;
      return sum;
    },
    byOperation() {
      return Object.fromEntries(tally);
    },
  };
}

/** Wrap a client so every call adds its consumed units to the tracker. */
export function withCapacity(client: DataClient, tracker: CapacityTracker): DataClient {
  return {
    async get(input) {
      const out = await client.get(input);
      tracker.record('get', out.consumed);
      return out;
    },
    async put(input) {
      const out = await client.put(input);
      tracker.record('put', out.consumed);
      return out;
    },
    async update(input) {
      const out = await client.update(input);
      tracker.record('update', out.consumed);
      return out;
    },
    async delete(input) {
      const out = await client.delete(input);
      tracker.record('delete', out.consumed);
      return out;
    },
    async query(input) {
      const out = await client.query(input);
      tracker.record('query', out.consumed);
      return out;
    },
    async transact(ops) {
      const out = await client.transact(ops);
      tracker.record('transact', out.consumed);
      return out;
    },
    async batchGet(input) {
      const out = await client.batchGet(input);
      tracker.record('batchGet', out.consumed);
      return out;
    },
    async batchWrite(input) {
      const out = await client.batchWrite(input);
      tracker.record('batchWrite', out.consumed);
      return out;
    },
  };
}

export interface WriteLimiterOptions {
  /** Write units allowed per second (the worker's global limit is 14 WU/s, plan 4.5). */
  unitsPerSecond: number;
  /** Clock in milliseconds. */
  nowMs?: () => number;
}

/** Token bucket with a one-second burst. Single process only. */
export interface WriteLimiter {
  tryTake(units: number): boolean;
  /** Milliseconds until `units` would be available. 0 when they are available now. */
  waitMs(units: number): number;
}

export function createWriteLimiter(options: WriteLimiterOptions): WriteLimiter {
  const rate = options.unitsPerSecond;
  const nowMs = options.nowMs ?? (() => Date.now());
  let tokens = rate;
  let last = nowMs();

  function refill(): void {
    const current = nowMs();
    tokens = Math.min(rate, tokens + ((current - last) / 1000) * rate);
    last = current;
  }

  return {
    tryTake(units) {
      refill();
      if (tokens < units) return false;
      tokens -= units;
      return true;
    },
    waitMs(units) {
      refill();
      if (tokens >= units) return 0;
      return Math.ceil(((units - tokens) / rate) * 1000);
    },
  };
}
