// Tenant context: the only way a tenant-scoped repository learns which tenant it serves. The
// context lives in AsyncLocalStorage and is set by three entry points only: the API auth
// middleware, the events handler after route resolution, and the worker after taking an account
// lease. Reading it without a value throws NoTenantContextError.

import { AsyncLocalStorage } from 'node:async_hooks';
import { NoTenantContextError } from './errors.ts';

const TENANT_ID = /^[0-9A-HJKMNP-TV-Z]{12}$/;

export type ActorKind = 'user' | 'system' | 'webhook' | 'worker';

export interface Actor {
  kind: ActorKind;
  /** A Cognito sub, a worker name, or a fixed label such as "webhook". Never personal data. */
  id: string;
}

export interface TenantContext {
  readonly tenantId: string;
  readonly accountId?: string;
  readonly actor: Actor;
}

const store = new AsyncLocalStorage<TenantContext>();

/** Build a context. Throws if the tenant id is not a 12-character Crockford id. */
export function tenantContext(input: {
  tenantId: string;
  accountId?: string;
  actor: Actor;
}): TenantContext {
  if (!TENANT_ID.test(input.tenantId)) {
    throw new RangeError('Tenant id is not a valid tenant identifier');
  }
  return input.accountId === undefined
    ? { tenantId: input.tenantId, actor: input.actor }
    : { tenantId: input.tenantId, accountId: input.accountId, actor: input.actor };
}

/** Run `fn` with `ctx` bound. Async work started inside `fn` keeps the binding. */
export function runWithTenant<T>(ctx: TenantContext, fn: () => T): T {
  return store.run(ctx, fn);
}

/** The bound context, or NoTenantContextError when none is bound. */
export function currentTenant(): TenantContext {
  const ctx = store.getStore();
  if (!ctx) throw new NoTenantContextError();
  return ctx;
}
