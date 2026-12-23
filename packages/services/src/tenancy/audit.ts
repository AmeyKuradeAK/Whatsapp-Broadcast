// Sensitive actions commit together with their audit row. The audit row is the first tenant write
// of the transaction, so if it cannot be stored the change does not happen either.

import type { TenantContext } from '@wbsaas/db';
import { auditWrite, type CrossScopeWrites, type RepoWrite } from '@wbsaas/db';
import { epochNow, type ResolvedDeps } from '../deps.ts';

export interface SensitiveAction {
  /** Dotted action name, for example "account.connect". */
  readonly action: string;
  /** What the action touched: an account id, a template name or "tenant". Never a token. */
  readonly target: string;
  readonly details?: Record<string, string | number | boolean>;
  /** Request id from the API layer, or "service" for work that has no request. */
  readonly requestId?: string;
}

/** Runs `writes` and the audit row in one transaction. Throws when either cannot commit. */
export async function commitSensitive(
  deps: ResolvedDeps,
  ctx: TenantContext,
  action: SensitiveAction,
  writes: CrossScopeWrites,
): Promise<void> {
  const audit = auditWrite({
    tid: ctx.tenantId,
    epochSeconds: epochNow(deps.clock),
    ulid: deps.newId(),
    actor: ctx.actor.id,
    action: action.action,
    target: action.target,
    requestId: action.requestId ?? 'service',
    details: action.details ?? {},
  });
  const tenant: RepoWrite[] = [audit, ...(writes.tenant ?? [])];
  await deps.db.transactAcross(
    { tenant, ...(writes.platform ? { platform: writes.platform } : {}) },
    ctx,
  );
}

/** Writes an audit row on its own. A failure throws, so the caller stops before its change. */
export async function auditOnly(
  deps: ResolvedDeps,
  ctx: TenantContext,
  action: SensitiveAction,
): Promise<void> {
  await commitSensitive(deps, ctx, action, {});
}
