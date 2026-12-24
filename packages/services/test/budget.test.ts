// Daily unique-recipient budget (Task 4, block C). Port of the budget half of test_rate_limiter.py:
// the moving 24 hour window, the safety margin, the fallback, and the one-count-per-contact rule.
// The property test compares the hourly-bucket count with a brute-force model: the bucket count may
// overstate the window, but it must never understate it.
import { describe, expect, it } from 'vitest';
import {
  BUDGET_FALLBACK_LIMIT,
  budgetState,
  dailyAllowance,
  isNewUnique,
  recordNewUnique,
  resolveDeps,
  setSendingEnabled,
} from '../src/index.ts';
import { createHarness, makeTenant } from './helpers.ts';

const DAY = 24 * 60 * 60;

/** Small deterministic generator (the same idea as core createSeededRandom). */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe('dailyAllowance', () => {
  it('applies the 0.8 safety margin to the tier, and falls back to 250 when the tier is unknown', () => {
    expect(dailyAllowance('TIER_250')).toBe(200);
    expect(dailyAllowance('TIER_1K')).toBe(800);
    expect(dailyAllowance('TIER_10K')).toBe(8000);
    expect(dailyAllowance('UNKNOWN')).toBe(Math.floor(BUDGET_FALLBACK_LIMIT * 0.8));
    expect(dailyAllowance('TIER_UNLIMITED')).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('recordNewUnique', () => {
  it('counts a contact once per 24 hours', async () => {
    const h = await createHarness();
    const t = await makeTenant(h);
    const deps = resolveDeps(h.deps);
    const now = Math.floor(h.clock.now().getTime() / 1000);
    expect(await isNewUnique(deps, t.owner, '106540352242922', 'c_one', now)).toBe(true);
    expect(await recordNewUnique(deps, t.owner, '106540352242922', 'c_one', now)).toBe(true);
    expect(await recordNewUnique(deps, t.owner, '106540352242922', 'c_one', now)).toBe(false);
    expect(await isNewUnique(deps, t.owner, '106540352242922', 'c_one', now + 3600)).toBe(false);
    const later = now + DAY + 1;
    expect(await isNewUnique(deps, t.owner, '106540352242922', 'c_one', later)).toBe(true);
    await h.close();
  });

  it('reports the used count and the allowance for a messaging tier', async () => {
    const h = await createHarness();
    const t = await makeTenant(h);
    await setSendingEnabled(h.deps, t.owner, true);
    const deps = resolveDeps(h.deps);
    const now = Math.floor(h.clock.now().getTime() / 1000);
    for (const key of ['c_a', 'c_b', 'c_c']) {
      await recordNewUnique(deps, t.owner, '106540352242922', key, now);
    }
    const state = await budgetState(deps, t.owner, '106540352242922', 'TIER_250', now);
    expect(state).toEqual({ used: 3, allowed: 200 });
    await h.close();
  });
});

describe('moving window property', () => {
  it('the hourly bucket count never undercounts the 24 hour window, and overcounts by at most one hour', async () => {
    const h = await createHarness();
    const t = await makeTenant(h);
    const deps = resolveDeps(h.deps);
    const random = seeded(20261224);
    const start = Math.floor(h.clock.now().getTime() / 1000);
    // 300 sends, each to a new contact, spread over 30 hours. They are recorded in time order and
    // the window is read after each one, so the sums only see sends that have happened.
    const sends: number[] = [];
    for (let index = 0; index < 300; index += 1) {
      sends.push(start + Math.floor(random() * 30 * 3600));
    }
    sends.sort((a, b) => a - b);
    for (const [index, at] of sends.entries()) {
      h.clock.advanceMs((at - Math.floor(h.clock.now().getTime() / 1000)) * 1000);
      expect(await recordNewUnique(deps, t.owner, 'WABA1', `c_prop${index}`, at)).toBe(true);
      const window = await budgetState(deps, t.owner, 'WABA1', 'TIER_UNLIMITED', at);
      const happened = sends.slice(0, index + 1);
      const exact = happened.filter((time) => time > at - DAY).length;
      const wide = happened.filter((time) => time > at - DAY - 3600).length;
      expect(window.used).toBeGreaterThanOrEqual(exact);
      expect(window.used).toBeLessThanOrEqual(wide);
    }
    await h.close();
  }, 120_000);
});