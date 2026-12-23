// Everything a service needs from the outside: the tenant-scoped data layer, the token vault, a
// clock and an id source. Services take this bundle and a TenantContext on every call.

import { type Clock, systemClock, ulid } from '@wbsaas/core';
import type { Db } from '@wbsaas/db';
import type { Vault } from '@wbsaas/security';

export interface ServiceDeps {
  readonly db: Db;
  readonly vault: Vault;
  readonly clock?: Clock;
  /** Returns a new ULID. Defaults to a ULID with the clock's time and random bytes. */
  readonly newId?: () => string;
  /** Waits for `ms` milliseconds. Replaced in tests so paced work does not take real time. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface ResolvedDeps {
  readonly db: Db;
  readonly vault: Vault;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly sleep: (ms: number) => Promise<void>;
}

export function resolveDeps(deps: ServiceDeps): ResolvedDeps {
  const clock = deps.clock ?? systemClock;
  return {
    db: deps.db,
    vault: deps.vault,
    clock,
    newId: deps.newId ?? (() => ulid(clock().getTime())),
    sleep: deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
  };
}

/** ISO 8601 UTC time for attributes. */
export function isoNow(clock: Clock): string {
  return clock().toISOString();
}

/** Epoch seconds for sort keys and TTLs. */
export function epochNow(clock: Clock): number {
  return Math.floor(clock().getTime() / 1000);
}
