// Leases: a conditional item that one worker holds for a while. Acquire succeeds when the lease
// is absent or expired. Renew and release succeed only for the current owner. All three are
// single conditional writes, so two concurrent acquirers cannot both win.

import { type Clock, systemClock } from '@wbsaas/core';
import { ConditionFailedError } from './errors.ts';
import { expr } from './expressions.ts';
import { platformKeys } from './keys.ts';
import type { PlatformRepo } from './tenantRepo.ts';

export interface LeaseOptions {
  clock?: Clock;
}

function nowSeconds(clock: Clock): number {
  return Math.floor(clock().getTime() / 1000);
}

/** Take the lease for `ttlSeconds` when it is free or expired. Returns false when another owner holds it. */
export async function acquireLease(
  platform: PlatformRepo,
  scope: string,
  owner: string,
  ttlSeconds: number,
  options: LeaseOptions = {},
): Promise<boolean> {
  const clock = options.clock ?? systemClock;
  const now = nowSeconds(clock);
  const key = platformKeys.lease(scope);
  try {
    await platform.put(
      { ...key, v: 1, t: 'lease', owner, leaseUntil: now + ttlSeconds },
      {
        condition: expr.or(expr.attributeNotExists('pk'), expr.compare('leaseUntil', '<', now)),
      },
    );
    return true;
  } catch (error) {
    if (error instanceof ConditionFailedError) return false;
    throw error;
  }
}

/** Extend a lease the caller still owns and that has not expired. Returns false otherwise. */
export async function renewLease(
  platform: PlatformRepo,
  scope: string,
  owner: string,
  ttlSeconds: number,
  options: LeaseOptions = {},
): Promise<boolean> {
  const clock = options.clock ?? systemClock;
  const now = nowSeconds(clock);
  try {
    await platform.update(
      platformKeys.lease(scope),
      { set: { leaseUntil: now + ttlSeconds } },
      {
        condition: expr.and(
          expr.compare('owner', '=', owner),
          expr.compare('leaseUntil', '>', now),
        ),
      },
    );
    return true;
  } catch (error) {
    if (error instanceof ConditionFailedError) return false;
    throw error;
  }
}

/** Give up a lease the caller owns. Returns false when it is not the caller's. */
export async function releaseLease(
  platform: PlatformRepo,
  scope: string,
  owner: string,
): Promise<boolean> {
  try {
    await platform.delete(platformKeys.lease(scope), {
      condition: expr.compare('owner', '=', owner),
    });
    return true;
  } catch (error) {
    if (error instanceof ConditionFailedError) return false;
    throw error;
  }
}
