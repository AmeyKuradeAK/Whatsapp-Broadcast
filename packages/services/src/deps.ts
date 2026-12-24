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
  /**
   * Platform kill switch (SSM, read by the caller). Missing or false means no outbound send: the
   * send path fails closed.
   */
  readonly outboundEnabled?: () => Promise<boolean>;
  /** Operator alert sink (the ops webhook). Missing means operator alerts are dropped, not raised. */
  readonly operatorAlert?: (alert: OperatorAlert) => Promise<void>;
}

/** Operator alert. Carries codes and ids only, never a token, phone number or message text. */
export interface OperatorAlert {
  readonly severity: 'info' | 'warning' | 'critical';
  readonly title: string;
  readonly tenantId?: string;
  readonly code?: string;
}

export interface ResolvedDeps {
  readonly db: Db;
  readonly vault: Vault;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly sleep: (ms: number) => Promise<void>;
  readonly outboundEnabled: () => Promise<boolean>;
  readonly operatorAlert: (alert: OperatorAlert) => Promise<void>;
}

export function resolveDeps(deps: ServiceDeps): ResolvedDeps {
  const clock = deps.clock ?? systemClock;
  return {
    db: deps.db,
    vault: deps.vault,
    clock,
    newId: deps.newId ?? (() => ulid(clock().getTime())),
    sleep: deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    outboundEnabled: deps.outboundEnabled ?? (async () => false),
    operatorAlert: deps.operatorAlert ?? (async () => {}),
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
