// Suppression: which contacts must not receive which kind of message. Scope "all" blocks every
// category (a STOP keyword). Scope "marketing" blocks marketing only (a user_preferences stop). A
// marketing block can also run until a time. Every change writes a suppression log row in the same
// transaction as the contact update.

import {
  type ContactItem,
  getContact,
  listSuppressions,
  suppressionWrite,
  type TenantContext,
  TransactionConditionFailedError,
  updateContactWrite,
} from '@wbsaas/db';
import { epochNow, isoNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { InvalidInputError } from './errors.ts';

export type SuppressionScope = 'all' | 'marketing';
export type MessageCategory = 'marketing' | 'utility' | 'authentication';

/** True when the contact has any opt-out, whatever its scope. */
export function isOptedOut(contact: ContactItem): boolean {
  return (
    (contact.optOut !== null && contact.optOut !== undefined) ||
    contact.optIn.status === 'opted_out'
  );
}

/**
 * True when a message of `category` must not be sent to the contact. Pure, so the send path and
 * tests can call it with any time.
 */
export function isSuppressed(
  contact: ContactItem,
  category: MessageCategory = 'marketing',
  now: Date = new Date(),
): boolean {
  if (contact.optIn.status === 'opted_out') return true;
  const scope = contact.optOut?.scope;
  if (scope === 'all') return true;
  if (category !== 'marketing') return false;
  if (scope === 'marketing') return true;
  const blockedUntil = contact.marketingBlockedUntil;
  return blockedUntil !== undefined && Date.parse(blockedUntil) > now.getTime();
}

export interface SuppressInput {
  readonly reason: string;
  readonly scope: SuppressionScope;
  /** Channel that caused it: "keyword" or "user_preferences". */
  readonly source: string;
}

/** Suppresses a contact and writes the log row. Returns false when the contact does not exist. */
export async function suppressContact(
  deps: ServiceDeps,
  ctx: TenantContext,
  key: string,
  input: SuppressInput,
): Promise<boolean> {
  if (input.scope !== 'all' && input.scope !== 'marketing') throw new InvalidInputError('SCOPE');
  const resolved = resolveDeps(deps);
  const tenant = deps.db.tenant(ctx);
  const contact = await getContact(tenant, key);
  if (!contact) return false;

  const at = isoNow(resolved.clock);
  const hadMarketing = contact.optIn.categories.includes('marketing');
  const optIn =
    input.scope === 'all'
      ? { ...contact.optIn, status: 'opted_out' as const, categories: [] }
      : {
          ...contact.optIn,
          categories: contact.optIn.categories.filter((category) => category !== 'marketing'),
        };
  try {
    await tenant.transact([
      updateContactWrite(ctx.tenantId, key, {
        set: {
          optIn,
          optOut: {
            at,
            reason: input.reason,
            scope: input.scope,
            source: input.source,
            ...(hadMarketing ? { hadMarketingOptIn: true } : {}),
          },
        },
      }),
      suppressionWrite({
        tid: ctx.tenantId,
        contactKey: key,
        epochSeconds: epochNow(resolved.clock),
        reason: input.reason,
        source: input.source,
        category: input.scope,
        actor: ctx.actor.id,
        at,
      }),
    ]);
  } catch (error) {
    if (error instanceof TransactionConditionFailedError) return false;
    throw error;
  }
  return true;
}

/** Blocks marketing to a contact until `untilIso`. Returns false when the contact does not exist. */
export async function setMarketingBlock(
  deps: ServiceDeps,
  ctx: TenantContext,
  key: string,
  untilIso: string,
): Promise<boolean> {
  if (Number.isNaN(Date.parse(untilIso))) throw new InvalidInputError('UNTIL');
  try {
    await deps.db
      .tenant(ctx)
      .transact([
        updateContactWrite(ctx.tenantId, key, { set: { marketingBlockedUntil: untilIso } }),
      ]);
  } catch (error) {
    if (error instanceof TransactionConditionFailedError) return false;
    throw error;
  }
  return true;
}

/** Suppression log rows for the tenant, newest first. */
export async function listSuppressionLog(deps: ServiceDeps, ctx: TenantContext, limit?: number) {
  return listSuppressions(deps.db.tenant(ctx), limit);
}
