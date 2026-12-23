// Platform routes: ROUTE#PN#<phoneNumberId> and ROUTE#WABA#<wabaId>. A route maps a Meta id to
// one tenant and account. A write claims the route only when it is free or already the same
// tenant's (reconnect). A different tenant's route fails the condition, so one number or WABA
// can never belong to two tenants.

import type { EntityItem } from '../entities.ts';
import { expr } from '../expressions.ts';
import type { KeyPair } from '../keys.ts';
import { platformKeys } from '../keys.ts';
import type { PlatformRepo, RepoWrite } from '../tenantRepo.ts';

export type RouteItem = EntityItem<'route'>;

export function routeKeys(
  phoneNumberId: string,
  wabaId: string,
): { phone: KeyPair; waba: KeyPair } {
  return {
    phone: platformKeys.routePhoneNumber(phoneNumberId),
    waba: platformKeys.routeWaba(wabaId),
  };
}

/** Claim write: free, or already owned by `tid`. */
export function claimRouteWrite(key: KeyPair, tid: string, accId: string): RepoWrite {
  return {
    put: { ...key, v: 1, t: 'route', tid, accId },
    condition: expr.or(expr.attributeNotExists('pk'), expr.compare('tid', '=', tid)),
  };
}

/** Release write: deletes the route only when `tid` owns it. */
export function releaseRouteWrite(key: KeyPair, tid: string): RepoWrite {
  return { delete: key, condition: expr.compare('tid', '=', tid) };
}

export async function getRoute(
  platform: PlatformRepo,
  key: KeyPair,
): Promise<RouteItem | undefined> {
  return (await platform.get(key)) as RouteItem | undefined;
}
