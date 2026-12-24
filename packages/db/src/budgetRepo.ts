// Daily unique-recipient budget items (plan 4.2): hourly buckets that count new unique recipients,
// and one marker per contact that says when it was last counted. The sum over the last 24 hourly
// buckets is the moving window. The marker is written with a condition, so one contact is counted
// once per window even when two sends race.
import { type Expression, expr } from './expressions.ts';
import { tenantKeys } from './keys.ts';
import type { RepoWrite, TenantRepo } from './tenantRepo.ts';

export const BUDGET_HOUR_TTL_SECONDS = 3 * 24 * 60 * 60;
export const BUDGET_UNIQUE_TTL_SECONDS = 2 * 24 * 60 * 60;

/** UTC hour bucket key, yyyymmddhh. */
export function hourBucketKey(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}`;
}

/** Adds one new unique recipient to the hour bucket. Creates the bucket when it is missing. */
export function budgetHourWrite(
  tid: string,
  portfolioId: string,
  hour: string,
  nowEpoch: number,
): RepoWrite {
  return {
    update: tenantKeys.budgetHour(tid, portfolioId, hour),
    changes: {
      set: { v: 1, t: 'budget_hour', ttl: nowEpoch + BUDGET_HOUR_TTL_SECONDS },
      add: { newUnique: 1 },
    },
  };
}

/**
 * The marker for a contact counted in this window. Written only when there is no marker, or the
 * marker is older than `cutoffEpoch`. A failed condition means the contact is already counted.
 */
export function budgetUniqueWrite(
  tid: string,
  portfolioId: string,
  contactKey: string,
  nowEpoch: number,
  cutoffEpoch: number,
): RepoWrite {
  const key = tenantKeys.budgetUnique(tid, portfolioId, contactKey);
  return {
    put: {
      ...key,
      v: 1,
      t: 'budget_unique',
      lastAt: nowEpoch,
      ttl: nowEpoch + BUDGET_UNIQUE_TTL_SECONDS,
    },
    condition: expr.or(expr.attributeNotExists('pk'), expr.compare('lastAt', '<', cutoffEpoch)),
  };
}

/** Sum of `newUnique` over the hourly buckets from `sinceHour` (inclusive) on. */
export async function budgetUsedSince(
  tenant: TenantRepo,
  portfolioId: string,
  sinceHour: string,
): Promise<number> {
  const prefix = tenantKeys.budgetBucketsPrefix(tenant.tenantId, portfolioId);
  const condition: Expression = expr.compare('sk', '>=', `${prefix.skPrefix}${sinceHour}`);
  const page = await tenant.query(prefix.pk, {
    skPrefix: prefix.skPrefix,
    sortCondition: condition,
  });
  return page.items.reduce((sum, item) => {
    const count = item['newUnique'];
    return sum + (typeof count === 'number' ? count : 0);
  }, 0);
}
