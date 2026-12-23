// Role checks. Two roles: `owner` (everything in the tenant, including connect and disconnect) and
// `member` (templates, contacts, campaigns). Only a user actor can hold a role. A worker, webhook
// or operator actor fails here, so it must use a function that does not check roles.

import type { TenantContext } from '@wbsaas/db';
import { getMembership, type Role } from '@wbsaas/db';
import type { ResolvedDeps } from '../deps.ts';
import { ForbiddenError } from '../errors.ts';

export type { Role } from '@wbsaas/db';

/** Returns the actor's role in the tenant when it is one of `allowed`. Throws ForbiddenError otherwise. */
export async function requireRole(
  deps: ResolvedDeps,
  ctx: TenantContext,
  allowed: readonly Role[],
): Promise<Role> {
  if (ctx.actor.kind !== 'user') throw new ForbiddenError();
  const membership = await getMembership(deps.db.platform(), ctx.actor.id, ctx.tenantId);
  if (!membership || !allowed.includes(membership.role)) throw new ForbiddenError();
  return membership.role;
}
