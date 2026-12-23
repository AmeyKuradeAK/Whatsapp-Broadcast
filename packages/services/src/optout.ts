// Opt-out handling. Two inputs: an inbound keyword (STOP and its tenant list) and a Meta
// user_preferences change for marketing. A keyword suppresses every category, a preference stop
// suppresses marketing only. The confirmation message is sent at most once per contact. The claim
// is written first, and it is released again when the send fails so the next delivery retries it.

import { normalizeE164 } from '@wbsaas/core';
import {
  ConditionFailedError,
  expr,
  getContact,
  type TenantContext,
  type TenantItem,
  tenantKeys,
  updateContactWrite,
} from '@wbsaas/db';
import type { UserPreference } from '@wbsaas/meta';
import { contactKeyFor, upsertContact } from './contacts.ts';
import { isoNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { suppressContact } from './suppression.ts';
import { getTenantItem } from './tenancy/tenants.ts';

/** The platform minimum. A tenant can add words but cannot remove this one. */
export const PLATFORM_OPT_OUT_KEYWORDS = ['stop'] as const;
/** Default list for a tenant that has not set its own. */
export const DEFAULT_OPT_OUT_KEYWORDS = [
  'stop',
  'unsubscribe',
  'cancel',
  'end',
  'quit',
  'optout',
] as const;

/** Lowercase, single spaces, and no trailing "." or "!". Matching is exact after this. */
export function normalizeKeywordText(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/[.!]+$/, '');
}

/** The keyword set for a tenant: the platform minimum plus the tenant's list (or the defaults). */
export function optOutKeywordsFor(tenant: TenantItem): ReadonlySet<string> {
  const configured = tenant.optOutKeywords ?? DEFAULT_OPT_OUT_KEYWORDS;
  return new Set(
    [...PLATFORM_OPT_OUT_KEYWORDS, ...configured].map(normalizeKeywordText).filter((k) => k !== ''),
  );
}

/** True only when the whole message is a keyword. "stop talking" is not a keyword. */
export function isOptOutKeyword(text: string, keywords: ReadonlySet<string>): boolean {
  return keywords.has(normalizeKeywordText(text));
}

export type KeywordOutcome = 'not_keyword' | 'unknown_sender' | 'already_confirmed' | 'confirmed';

/**
 * Handles an inbound message. A keyword suppresses the contact for every category and sends the
 * confirmation once. A sender with no contact in this tenant is ignored (no error, no new contact).
 */
export async function handleInboundKeyword(
  deps: ServiceDeps,
  ctx: TenantContext,
  input: {
    readonly phoneE164: string;
    readonly text: string;
    readonly sendConfirmation: () => Promise<void>;
  },
): Promise<KeywordOutcome> {
  const tenant = await getTenantItem(deps, ctx);
  if (!isOptOutKeyword(input.text, optOutKeywordsFor(tenant))) return 'not_keyword';
  const key = await contactKeyFor(deps, ctx, input.phoneE164);
  const contact = await getContact(deps.db.tenant(ctx), key);
  if (!contact) return 'unknown_sender';
  if (contact.optOut?.scope !== 'all') {
    await suppressContact(deps, ctx, key, {
      reason: 'user_opt_out',
      scope: 'all',
      source: 'keyword',
    });
  }
  return confirmOnce(deps, ctx, key, input.sendConfirmation);
}

/**
 * Sends the confirmation once. The claim is a conditional write that also requires the contact to
 * exist, so the claim cannot create a partial item. A failed send releases the claim and rethrows.
 */
async function confirmOnce(
  deps: ServiceDeps,
  ctx: TenantContext,
  key: string,
  sendConfirmation: () => Promise<void>,
): Promise<'confirmed' | 'already_confirmed'> {
  const resolved = resolveDeps(deps);
  const tenant = deps.db.tenant(ctx);
  const contactKey = tenantKeys.contact(ctx.tenantId, key);
  try {
    await tenant.update(
      contactKey,
      { set: { optOutConfirmedAt: isoNow(resolved.clock) } },
      {
        condition: expr.and(
          expr.attributeExists('pk'),
          expr.attributeNotExists('optOutConfirmedAt'),
        ),
      },
    );
  } catch (error) {
    if (error instanceof ConditionFailedError) return 'already_confirmed';
    throw error;
  }
  try {
    await sendConfirmation();
  } catch (error) {
    await tenant.update(contactKey, { remove: ['optOutConfirmedAt'] });
    throw error;
  }
  return 'confirmed';
}

/**
 * Applies Meta's marketing preference changes. Only the phone number identifies a contact here: a
 * preference that carries only a BSUID is ignored. A stale event (older than the stored
 * preference) changes nothing. A resume lifts only a marketing-scope opt-out, never a keyword stop.
 */
export async function handleUserPreferences(
  deps: ServiceDeps,
  ctx: TenantContext,
  preferences: readonly UserPreference[],
): Promise<void> {
  const tenant = deps.db.tenant(ctx);
  for (const pref of preferences) {
    if (pref.category !== 'marketing_messages') continue;
    if (pref.value !== 'stop' && pref.value !== 'resume') continue;
    if (!pref.wa_id) continue;
    const phone = normalizeE164(`+${pref.wa_id}`);
    if (!phone.ok) continue;
    const sentAt = Number.isFinite(pref.timestamp)
      ? new Date(Number(pref.timestamp) * 1000).toISOString()
      : isoNow(resolveDeps(deps).clock);
    const key = await contactKeyFor(deps, ctx, phone.value);
    let contact = await getContact(tenant, key);

    if (pref.value === 'stop') {
      if (!contact) {
        await upsertContact(deps, ctx, { phoneE164: phone.value });
        contact = await getContact(tenant, key);
      }
      if (!contact || contact.optOut) continue;
      if (contact.marketingPreferenceAt && sentAt < contact.marketingPreferenceAt) continue;
      await suppressContact(deps, ctx, key, {
        reason: 'user_preference_stop',
        scope: 'marketing',
        source: 'user_preferences',
      });
      await tenant.transact([
        updateContactWrite(ctx.tenantId, key, { set: { marketingPreferenceAt: sentAt } }),
      ]);
      continue;
    }

    if (contact?.optOut?.scope !== 'marketing') continue;
    if (contact.marketingPreferenceAt && sentAt < contact.marketingPreferenceAt) continue;
    const restore =
      contact.optOut?.hadMarketingOptIn === true && contact.optIn.status === 'opted_in';
    const categories = restore
      ? [...new Set([...contact.optIn.categories, 'marketing'])]
      : contact.optIn.categories;
    await tenant.transact([
      updateContactWrite(
        ctx.tenantId,
        key,
        {
          set: {
            marketingPreferenceAt: sentAt,
            ...(restore ? { optIn: { ...contact.optIn, categories } } : {}),
          },
          remove: ['optOut'],
        },
        expr.attributeExists('optOut'),
      ),
    ]);
  }
}
