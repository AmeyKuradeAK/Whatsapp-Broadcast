// Contacts with consent evidence. A contact is keyed by the HMAC of its phone number with the
// tenant pepper, so the key never holds the number. A contact enters the list only with consent
// evidence (CSV import or an explicit opt-in). BSUID-only senders have no contact and are ignored.

import { createHash } from 'node:crypto';
import {
  CONTACT_CATEGORIES,
  type ContactCategory,
  contactKey,
  isE164,
  parseContactCsv,
} from '@wbsaas/core';
import {
  bsuidAliasWrite,
  type ContactItem,
  contactWrite,
  getContact,
  ItemValidationError,
  type KeyPair,
  type RepoWrite,
  type TenantContext,
  tenantKeys,
  updateContactWrite,
} from '@wbsaas/db';
import { isoNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { InvalidInputError } from './errors.ts';
import { isOptedOut } from './suppression.ts';
import { auditOnly } from './tenancy/audit.ts';
import { requireRole } from './tenancy/roles.ts';
import { getTenantItem, tenantPepper } from './tenancy/tenants.ts';

/** Rows written per second during a CSV import (plan 4.5: 10 WU/s). */
export const IMPORT_ROWS_PER_SECOND = 10;

export interface UpsertContactInput {
  readonly phoneE164: string;
  readonly name?: string;
  readonly bsuid?: string;
  readonly language?: string;
  readonly attributes?: Readonly<Record<string, string>>;
}

export interface UpsertResult {
  readonly contactKey: string;
  readonly created: boolean;
}

/** The stored key for a phone number in one tenant. */
export async function contactKeyFor(
  deps: ServiceDeps,
  ctx: TenantContext,
  phoneE164: string,
): Promise<string> {
  if (!isE164(phoneE164)) throw new InvalidInputError('PHONE');
  return contactKey(await tenantPepper(deps, ctx), phoneE164);
}

/** Finds or creates the contact for a phone number. Fills only blank fields of an existing contact. */
export async function upsertContact(
  deps: ServiceDeps,
  ctx: TenantContext,
  input: UpsertContactInput,
): Promise<UpsertResult> {
  const resolved = resolveDeps(deps);
  const key = await contactKeyFor(deps, ctx, input.phoneE164);
  const tenant = deps.db.tenant(ctx);
  const existing = await getContact(tenant, key);
  const now = isoNow(resolved.clock);
  const writes: RepoWrite[] = [];
  const attributes =
    input.attributes && Object.keys(input.attributes).length > 0 ? input.attributes : null;

  if (!existing) {
    const item: ContactItem = {
      ...tenantKeys.contact(ctx.tenantId, key),
      v: 1,
      t: 'contact',
      phoneE164: input.phoneE164,
      ...(input.bsuid ? { bsuid: input.bsuid } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.language ? { language: input.language } : {}),
      ...(attributes ? { attributes: { ...attributes } } : {}),
      tags: [],
      optIn: { status: 'none', source: 'none', at: now, categories: [] },
      optOut: null,
      createdAt: now,
    };
    writes.push(contactWrite(item, { createOnly: true }));
  } else {
    const set: Record<string, unknown> = {};
    if (input.name && !existing.name) set['name'] = input.name;
    if (input.language && !existing.language) set['language'] = input.language;
    if (input.bsuid && !existing.bsuid) set['bsuid'] = input.bsuid;
    if (attributes) set['attributes'] = { ...(existing.attributes ?? {}), ...attributes };
    if (Object.keys(set).length > 0) writes.push(updateContactWrite(ctx.tenantId, key, { set }));
  }
  if (input.bsuid) writes.push(bsuidAliasWrite(ctx.tenantId, input.bsuid, key));
  if (writes.length > 0) await tenant.transact(writes);
  return { contactKey: key, created: !existing };
}

export async function findContactByPhone(
  deps: ServiceDeps,
  ctx: TenantContext,
  phoneE164: string,
): Promise<ContactItem | undefined> {
  return getContact(deps.db.tenant(ctx), await contactKeyFor(deps, ctx, phoneE164));
}

export interface OptInInput {
  readonly source: string;
  readonly consentText: string;
  /** ISO 8601 time of the consent. */
  readonly consentAt: string;
  readonly categories: readonly ContactCategory[];
  readonly evidenceRef?: string;
  /** Lets an explicit resume lift an earlier opt-out. Never used by import. */
  readonly overrideSuppression?: boolean;
}

/**
 * Stores opt-in evidence. Returns false when the contact is missing, or when it opted out and the
 * caller did not override. Categories are merged with existing ones.
 */
export async function recordOptIn(
  deps: ServiceDeps,
  ctx: TenantContext,
  key: string,
  input: OptInInput,
): Promise<boolean> {
  const tenant = deps.db.tenant(ctx);
  const contact = await getContact(tenant, key);
  if (!contact) return false;
  const opted = isOptedOut(contact);
  if (opted && !input.overrideSuppression) return false;

  const requested = [...new Set(input.categories)].filter((category) =>
    (CONTACT_CATEGORIES as readonly string[]).includes(category),
  );
  if (requested.length === 0) throw new InvalidInputError('CATEGORIES');
  const previous = contact.optIn.status === 'opted_in' ? contact.optIn.categories : [];
  const merged = [...new Set([...previous, ...requested])];

  const optIn = {
    status: 'opted_in' as const,
    source: input.source,
    consentText: input.consentText,
    ...(input.evidenceRef ? { evidenceRef: input.evidenceRef } : {}),
    at: input.consentAt,
    categories: merged,
  };
  const clear = opted ? ['optOut', 'optOutConfirmedAt'] : [];
  await tenant.transact([
    updateContactWrite(ctx.tenantId, key, {
      set: { optIn },
      ...(clear.length > 0 ? { remove: clear } : {}),
    }),
  ]);
  return true;
}

export interface ImportRejection {
  readonly row: number;
  readonly reason: string;
  readonly column?: string;
}

export interface ImportResult {
  readonly accepted: number;
  readonly rejected: readonly ImportRejection[];
  /** SHA-256 of the file as uploaded, stored in the attestation audit row. */
  readonly fileSha256: string;
}

/**
 * Imports a consent CSV. The owner or a member must tick the attestation box. The attestation
 * audit row (user, time, file hash, counts) is written first. If it cannot be stored, nothing is
 * imported. Rows are paced to IMPORT_ROWS_PER_SECOND.
 */
export async function importContacts(
  deps: ServiceDeps,
  ctx: TenantContext,
  csv: string,
  options: { readonly attested: boolean },
): Promise<ImportResult> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  if (options.attested !== true) throw new InvalidInputError('ATTESTATION');
  const tenant = await getTenantItem(deps, ctx);

  const parsed = parseContactCsv(csv, {
    defaultCountryCode: tenant.defaultCountryCode,
    now: resolved.clock().getTime(),
  });
  if (!parsed.ok) throw new InvalidInputError(parsed.error);
  const fileSha256 = createHash('sha256').update(csv, 'utf8').digest('hex');
  await auditOnly(resolved, ctx, {
    action: 'contacts.import',
    target: 'contacts',
    details: {
      accepted: parsed.value.accepted.length,
      rejected: parsed.value.rejected.length,
      fileSha256,
    },
  });

  const rejected: ImportRejection[] = parsed.value.rejected.map((row) => ({
    row: row.row,
    reason: row.reason,
    ...(row.column ? { column: row.column } : {}),
  }));
  let accepted = 0;
  let windowStart = resolved.clock().getTime();
  let inWindow = 0;
  for (const row of parsed.value.accepted) {
    if (inWindow >= IMPORT_ROWS_PER_SECOND) {
      const wait = windowStart + 1000 - resolved.clock().getTime();
      if (wait > 0) await resolved.sleep(wait);
      windowStart = resolved.clock().getTime();
      inWindow = 0;
    }
    inWindow += 1;
    try {
      const upsert = await upsertContact(deps, ctx, {
        phoneE164: row.phoneE164,
        ...(row.name ? { name: row.name } : {}),
        ...(row.bsuid ? { bsuid: row.bsuid } : {}),
        ...(row.language ? { language: row.language } : {}),
        ...(Object.keys(row.attributes).length > 0 ? { attributes: row.attributes } : {}),
      });
      const stored = await recordOptIn(deps, ctx, upsert.contactKey, {
        source: row.consentSource,
        consentText: row.consentText,
        consentAt: row.consentAt,
        categories: row.categories,
        ...(row.evidenceRef ? { evidenceRef: row.evidenceRef } : {}),
      });
      if (stored) accepted += 1;
      else rejected.push({ row: row.row, reason: 'CONTACT_OPTED_OUT' });
    } catch (error) {
      if (!(error instanceof ItemValidationError)) throw error;
      rejected.push({ row: row.row, reason: 'FIELD_INVALID' });
    }
  }
  rejected.sort((a, b) => a.row - b.row);
  return { accepted, rejected, fileSha256 };
}

export interface ContactFilter {
  readonly tag?: string;
  readonly optIn?: ContactItem['optIn']['status'];
}

/**
 * One page of contacts. The filter runs on each page, so a page can hold fewer than `limit` rows.
 * Pass `lastKey` back for the next page.
 */
export async function listContacts(
  deps: ServiceDeps,
  ctx: TenantContext,
  options: {
    readonly filter?: ContactFilter;
    readonly limit?: number;
    readonly startKey?: KeyPair;
  } = {},
): Promise<{ items: ContactItem[]; lastKey?: KeyPair }> {
  const prefix = tenantKeys.contactsPrefix(ctx.tenantId);
  const tenant = deps.db.tenant(ctx);
  const page = await tenant.query(prefix.pk, {
    skPrefix: prefix.skPrefix,
    limit: options.limit ?? 50,
    ...(options.startKey ? { startKey: options.startKey } : {}),
  });
  const filter = options.filter ?? {};
  const items = (page.items as ContactItem[]).filter(
    (item) =>
      (filter.tag === undefined || item.tags.includes(filter.tag)) &&
      (filter.optIn === undefined || item.optIn.status === filter.optIn),
  );
  return page.lastKey ? { items, lastKey: page.lastKey } : { items };
}
