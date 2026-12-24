// Daily unique-recipient budget (plan 4.2 budget items, 5.1 rate_limiter.py). A send to a contact
// that was not counted in the last 24 hours is a new unique recipient. Meta caps those per number,
// so the send path checks the budget before it claims a recipient.
//
// The count is the sum of hourly buckets from the hour of (now - 24 h). That hour can be up to an
// hour older than the window, so the count can overstate the window but never understate it. A
// contact's marker is written in the same transaction as its bucket, so the two stay in step.
import {
  budgetHourWrite,
  budgetUniqueWrite,
  budgetUsedSince,
  hourBucketKey,
  type TenantContext,
  TransactionConditionFailedError,
  tenantKeys,
} from '@wbsaas/db';
import { parseLimit } from './accountEvents.ts';
import type { ResolvedDeps } from './deps.ts';

export const DAY_SECONDS = 24 * 60 * 60;
export const BUDGET_SAFETY_MARGIN = 0.8;
/** Used when the stored messaging limit tier is unknown (plan 5.1, DAILY_LIMIT_FALLBACK). */
export const BUDGET_FALLBACK_LIMIT = 250;

/** Unique recipients allowed in 24 hours for a messaging limit tier, after the safety margin. */
export function dailyAllowance(messagingLimit: string): number {
  const parsed = parseLimit(messagingLimit);
  const base = parsed === null ? BUDGET_FALLBACK_LIMIT : parsed.unlimited ? Infinity : parsed.limit;
  return Math.floor(base * BUDGET_SAFETY_MARGIN);
}

export interface BudgetState {
  readonly used: number;
  readonly allowed: number;
}

/** Unique recipients used in the window, and the allowance for the account's tier. */
export async function budgetState(
  deps: ResolvedDeps,
  ctx: TenantContext,
  portfolioId: string,
  messagingLimit: string,
  nowEpoch: number,
): Promise<BudgetState> {
  const used = await budgetUsedSince(
    deps.db.tenant(ctx),
    portfolioId,
    hourBucketKey(nowEpoch - DAY_SECONDS),
  );
  return { used, allowed: dailyAllowance(messagingLimit) };
}

/** True when one more unique recipient fits in the budget. */
export function hasRoom(state: BudgetState): boolean {
  return state.used + 1 <= state.allowed;
}

/** The first second of the next hour bucket: when a deferred send gets room again, at the earliest. */
export function nextHourEpoch(nowEpoch: number): number {
  return (Math.floor(nowEpoch / 3600) + 1) * 3600;
}

/** False when the contact already has a marker inside the window (not a new unique). */
export async function isNewUnique(
  deps: ResolvedDeps,
  ctx: TenantContext,
  portfolioId: string,
  contactKey: string,
  nowEpoch: number,
): Promise<boolean> {
  const marker = await deps.db
    .tenant(ctx)
    .get(tenantKeys.budgetUnique(ctx.tenantId, portfolioId, contactKey));
  const lastAt = marker?.['lastAt'];
  return !(typeof lastAt === 'number' && lastAt > nowEpoch - DAY_SECONDS);
}

/**
 * Counts a new unique recipient: the marker and the hourly bucket in one transaction. Returns false
 * when another send already counted this contact (the condition failed), so nothing is counted twice.
 */
export async function recordNewUnique(
  deps: ResolvedDeps,
  ctx: TenantContext,
  portfolioId: string,
  contactKey: string,
  nowEpoch: number,
): Promise<boolean> {
  try {
    await deps.db
      .tenant(ctx)
      .transact([
        budgetUniqueWrite(ctx.tenantId, portfolioId, contactKey, nowEpoch, nowEpoch - DAY_SECONDS),
        budgetHourWrite(ctx.tenantId, portfolioId, hourBucketKey(nowEpoch), nowEpoch),
      ]);
    return true;
  } catch (error) {
    if (error instanceof TransactionConditionFailedError) return false;
    throw error;
  }
}
