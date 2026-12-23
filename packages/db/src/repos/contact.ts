// Contact items (T#<tid> / C#<contactKey>) and BSUID aliases (T#<tid> / BS#<bsuid>). A contact key
// is an HMAC of the phone number with the tenant pepper, so the same phone number in two tenants
// gives two unrelated items.

import type { EntityItem } from '../entities.ts';
import { type Expression, expr } from '../expressions.ts';
import type { KeyPair } from '../keys.ts';
import { tenantKeys } from '../keys.ts';
import type { RepoWrite, TenantRepo } from '../tenantRepo.ts';

export type ContactItem = EntityItem<'contact'>;
export type BsuidAliasItem = EntityItem<'bsuid_alias'>;

export async function getContact(
  tenant: TenantRepo,
  contactKey: string,
): Promise<ContactItem | undefined> {
  return (await tenant.get(tenantKeys.contact(tenant.tenantId, contactKey))) as
    | ContactItem
    | undefined;
}

export async function getBsuidAlias(
  tenant: TenantRepo,
  bsuid: string,
): Promise<BsuidAliasItem | undefined> {
  return (await tenant.get(tenantKeys.bsuidAlias(tenant.tenantId, bsuid))) as
    | BsuidAliasItem
    | undefined;
}

/** One page of contacts (hash order, no sort). Filters are applied by the caller to the page. */
export async function contactsPage(
  tenant: TenantRepo,
  limit: number,
  startKey?: KeyPair,
): Promise<{ items: ContactItem[]; lastKey?: KeyPair }> {
  const prefix = tenantKeys.contactsPrefix(tenant.tenantId);
  const page = await tenant.query(prefix.pk, {
    skPrefix: prefix.skPrefix,
    limit,
    ...(startKey ? { startKey } : {}),
  });
  return page.lastKey
    ? { items: page.items as ContactItem[], lastKey: page.lastKey }
    : { items: page.items as ContactItem[] };
}

export function contactWrite(item: ContactItem, options: { createOnly?: boolean } = {}): RepoWrite {
  return options.createOnly
    ? { put: item, condition: expr.attributeNotExists('pk') }
    : { put: item };
}

export function bsuidAliasWrite(tid: string, bsuid: string, contactKey: string): RepoWrite {
  return {
    put: { ...tenantKeys.bsuidAlias(tid, bsuid), v: 1, t: 'bsuid_alias', contactKey },
  };
}

/** Update a contact only when it exists. The changes are partial and not schema-checked. */
export function updateContactWrite(
  tid: string,
  contactKey: string,
  changes: { set?: Record<string, unknown>; remove?: string[] },
  condition?: Expression,
): RepoWrite {
  return {
    update: tenantKeys.contact(tid, contactKey),
    changes: {
      set: changes.set ?? {},
      ...(changes.remove ? { remove: changes.remove } : {}),
    },
    condition: condition
      ? expr.and(expr.attributeExists('pk'), condition)
      : expr.attributeExists('pk'),
  };
}
