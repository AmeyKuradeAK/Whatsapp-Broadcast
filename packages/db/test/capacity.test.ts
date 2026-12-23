import { createManualClock } from '@wbsaas/core';
import { createTestDdb } from '@wbsaas/testing';
import { describe, expect, it } from 'vitest';
import {
  createCapacityTracker,
  createWriteLimiter,
  itemBytes,
  readUnits,
  withCapacity,
  writeUnits,
} from '../src/index.ts';

describe('capacity tally', () => {
  it('sums recorded units and keeps a per-operation tally', () => {
    const tracker = createCapacityTracker();
    tracker.record('put', 1);
    tracker.record('put', 2);
    tracker.record('get', 0.5);
    expect(tracker.total()).toBe(3.5);
    expect(tracker.byOperation()).toEqual({ put: 3, get: 0.5 });
  });

  it('wraps a client so each call adds its consumed units', async () => {
    const ddb = createTestDdb({ table: { name: 'wbsaas-cap' } });
    const tracker = createCapacityTracker();
    const client = withCapacity(ddb.client, tracker);
    await client.put({ table: 'wbsaas-cap', item: { pk: 'A', sk: 'X', blob: 'x'.repeat(2000) } });
    await client.get({ table: 'wbsaas-cap', key: { pk: 'A', sk: 'X' }, consistent: true });
    expect(tracker.byOperation()).toEqual({ put: 2, get: 1 });
  });
});

describe('estimator', () => {
  it('writes cost 1 WU per KB rounded up; reads cost RCU per 4 KB, half when eventually consistent', () => {
    expect(writeUnits(0)).toBe(1);
    expect(writeUnits(2048)).toBe(2);
    expect(writeUnits(2049)).toBe(3);
    expect(readUnits(8192, true)).toBe(2);
    expect(readUnits(8192, false)).toBe(1);
  });

  it('item size is the UTF-8 length of its JSON form', () => {
    expect(itemBytes({ a: 'é' })).toBe(Buffer.byteLength('{"a":"é"}', 'utf8'));
  });
});

describe('in-process write limiter (worker global limit 14 WU/s)', () => {
  it('allows one second of burst, then refills at the configured rate', () => {
    const clock = createManualClock(new Date(0));
    const limiter = createWriteLimiter({ unitsPerSecond: 14, nowMs: () => clock.now().getTime() });
    expect(limiter.tryTake(14)).toBe(true);
    expect(limiter.tryTake(1)).toBe(false);
    expect(limiter.waitMs(1)).toBe(72);
    clock.advanceMs(72);
    expect(limiter.tryTake(1)).toBe(true);
    clock.advanceMs(10_000);
    expect(limiter.tryTake(14)).toBe(true);
    expect(limiter.tryTake(1)).toBe(false);
  });
});
