// Account health for one WhatsApp number: the circuit (stops sending from that number), the
// quality rating and the messaging limit tier. Replaces the Python webhook handlers with a sync
// that polls Meta (hourly, or on demand). A circuit is per account, never platform-wide.
//
// Circuit rules:
// - Opened by a send error (system) or by a RED quality rating (quality). Opens once: a second open
//   while it is already open returns 'already_open' and raises no second alert.
// - Closed by the tenant owner (audited), or by a quality recovery only when the quality sync opened
//   it. An operator or system circuit is never closed by a quality recovery.
import {
  expr,
  getAccount,
  notificationItem,
  type TenantContext,
  TransactionConditionFailedError,
  tenantKeys,
} from '@wbsaas/db';
import { getPhoneNumber } from '@wbsaas/meta';
import { epochNow, isoNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { AccountNotFoundError } from './errors.ts';
import type { AccountMetaResolver } from './tenancy/accounts.ts';
import { commitSensitive } from './tenancy/audit.ts';
import { requireRole } from './tenancy/roles.ts';

export type CircuitOpener = 'system' | 'quality';

export type ParsedLimit =
  { readonly unlimited: true } | { readonly unlimited: false; readonly limit: number };

const QUALITY_VALUES = ['GREEN', 'YELLOW', 'RED', 'UNKNOWN'] as const;
export type QualityRating = (typeof QUALITY_VALUES)[number];

/**
 * Parses a Meta messaging limit tier: TIER_50, TIER_250, TIER_1K, TIER_10K, TIER_100K, or
 * TIER_UNLIMITED. Returns null for anything else (the caller keeps the stored value).
 */
export function parseLimit(value: string | null | undefined): ParsedLimit | null {
  if (!value) return null;
  const text = value.trim().toUpperCase();
  if (text === 'TIER_UNLIMITED') return { unlimited: true };
  const match = /^TIER_(\d+)(K?)$/.exec(text);
  if (!match || match[1] === undefined) return null;
  const scale = match[2] === 'K' ? 1000 : 1;
  return { unlimited: false, limit: Number(match[1]) * scale };
}

/** True when the new tier allows fewer messages than the stored one. */
export function limitLowered(stored: string, next: string): boolean {
  const before = parseLimit(stored);
  const after = parseLimit(next);
  if (!before || !after) return false;
  if (before.unlimited) return !after.unlimited;
  if (after.unlimited) return false;
  return after.limit < before.limit;
}

async function alertOperator(
  deps: ReturnType<typeof resolveDeps>,
  alert: Parameters<ReturnType<typeof resolveDeps>['operatorAlert']>[0],
): Promise<void> {
  try {
    await deps.operatorAlert(alert);
  } catch {
    // Alerts never break the action that raised them.
  }
}

/** Opens the account circuit once. Writes a tenant notification in the same transaction. */
export async function openCircuit(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
  input: { readonly reason: string; readonly code: number | null; readonly by: CircuitOpener },
): Promise<'opened' | 'already_open'> {
  const resolved = resolveDeps(deps);
  const at = isoNow(resolved.clock);
  const epoch = epochNow(resolved.clock);
  const key = tenantKeys.account(ctx.tenantId, accountId);
  try {
    await deps.db.tenant(ctx).transact([
      {
        update: key,
        changes: {
          set: {
            circuitOpen: true,
            circuitReason: input.reason,
            circuitCode: input.code,
            circuitAt: at,
            circuitBy: input.by,
          },
        },
        condition: expr.and(expr.attributeExists('pk'), expr.compare('circuitOpen', '=', false)),
      },
      {
        put: notificationItem({
          tid: ctx.tenantId,
          epochSeconds: epoch,
          ulid: resolved.newId(),
          kind: 'circuit_open',
          text: `Sending from one WhatsApp number was paused (${input.reason}). Close it in Account health once the cause is fixed.`,
        }),
      },
    ]);
  } catch (error) {
    if (error instanceof TransactionConditionFailedError) return 'already_open';
    throw error;
  }
  await alertOperator(resolved, {
    severity: 'warning',
    title: 'Account circuit opened',
    tenantId: ctx.tenantId,
    code: input.code === null ? input.reason : String(input.code),
  });
  return 'opened';
}

/** Owner closes a circuit. Audited in the same transaction. Returns 'not_open' when already closed. */
export async function closeCircuit(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
): Promise<'closed' | 'not_open'> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner']);
  const account = await getAccount(deps.db.tenant(ctx), accountId);
  if (!account) throw new AccountNotFoundError();
  if (!account.circuitOpen) return 'not_open';
  try {
    await commitSensitive(
      resolved,
      ctx,
      { action: 'account.circuit_close', target: accountId },
      {
        tenant: [
          clearCircuitWrite(ctx.tenantId, accountId, expr.compare('circuitOpen', '=', true)),
        ],
      },
    );
  } catch (error) {
    if (error instanceof TransactionConditionFailedError) return 'not_open';
    throw error;
  }
  return 'closed';
}

function clearCircuitWrite(
  tid: string,
  accountId: string,
  condition: ReturnType<typeof expr.compare>,
) {
  return {
    update: tenantKeys.account(tid, accountId),
    changes: {
      set: {
        circuitOpen: false,
        circuitReason: null,
        circuitCode: null,
        circuitAt: null,
        circuitBy: null,
      },
    },
    condition,
  };
}

export interface AccountSyncResult {
  readonly qualityRating: QualityRating;
  readonly messagingLimit: string;
  readonly circuitOpen: boolean;
}

/**
 * Reads the quality rating and limit tier from Meta and stores them. A lower limit raises a tenant
 * notification. A RED rating opens the circuit (quality). A recovery closes only a quality circuit.
 */
export async function syncAccountState(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
  resolve: AccountMetaResolver,
): Promise<AccountSyncResult> {
  const resolved = resolveDeps(deps);
  const { client, ref, account } = await resolve(ctx, accountId);
  const details = await getPhoneNumber(client, ref);
  const quality: QualityRating = (QUALITY_VALUES as readonly string[]).includes(
    details.qualityRating ?? '',
  )
    ? (details.qualityRating as QualityRating)
    : 'UNKNOWN';
  const limit = details.messagingLimitTier ?? account.messagingLimit;
  const tenant = deps.db.tenant(ctx);
  await tenant.update(tenantKeys.account(ctx.tenantId, accountId), {
    set: { qualityRating: quality, messagingLimit: limit },
  });
  if (limitLowered(account.messagingLimit, limit)) {
    await tenant.put(
      notificationItem({
        tid: ctx.tenantId,
        epochSeconds: epochNow(resolved.clock),
        ulid: resolved.newId(),
        kind: 'messaging_limit_lowered',
        text: `The messaging limit for one WhatsApp number was lowered to ${limit}.`,
      }),
    );
  }
  let circuitOpen = account.circuitOpen;
  if (quality === 'RED' && !account.circuitOpen) {
    const opened = await openCircuit(deps, ctx, accountId, {
      reason: 'quality_red',
      code: null,
      by: 'quality',
    });
    circuitOpen = opened === 'opened' || account.circuitOpen;
  } else if (quality !== 'RED' && account.circuitOpen && account.circuitBy === 'quality') {
    try {
      await tenant.transact([
        clearCircuitWrite(
          ctx.tenantId,
          accountId,
          expr.and(expr.attributeExists('pk'), expr.compare('circuitBy', '=', 'quality')),
        ),
        {
          put: notificationItem({
            tid: ctx.tenantId,
            epochSeconds: epochNow(resolved.clock),
            ulid: resolved.newId(),
            kind: 'circuit_closed',
            text: 'Quality recovered, so sending from one WhatsApp number resumed.',
          }),
        },
      ]);
      circuitOpen = false;
    } catch (error) {
      if (!(error instanceof TransactionConditionFailedError)) throw error;
    }
  }
  return { qualityRating: quality, messagingLimit: limit, circuitOpen };
}
