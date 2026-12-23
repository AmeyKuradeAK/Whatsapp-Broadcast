// Template items (T#<tid> / TPL#<accId>#<name>#<lang>). Every read and write is scoped to one
// account: the key prefix is built from the account id, so a sync for one account can never reach
// another account's rows, even inside the same tenant.

import type { EntityItem } from '../entities.ts';
import { expr } from '../expressions.ts';
import { tenantKeys } from '../keys.ts';
import type { RepoWrite, TenantRepo } from '../tenantRepo.ts';

export type TemplateItem = EntityItem<'template'>;

export async function getTemplate(
  tenant: TenantRepo,
  accId: string,
  name: string,
  language: string,
): Promise<TemplateItem | undefined> {
  const key = tenantKeys.template(tenant.tenantId, accId, name, language);
  return (await tenant.get(key)) as TemplateItem | undefined;
}

/** Every stored template of one account, including DELETED rows. */
export async function listTemplatesOfAccount(
  tenant: TenantRepo,
  accId: string,
): Promise<TemplateItem[]> {
  const prefix = tenantKeys.templatesPrefix(tenant.tenantId, accId);
  const items: TemplateItem[] = [];
  let startKey: { pk: string; sk: string } | undefined;
  do {
    const page = await tenant.query(prefix.pk, {
      skPrefix: prefix.skPrefix,
      ...(startKey ? { startKey } : {}),
    });
    items.push(...(page.items as TemplateItem[]));
    startKey = page.lastKey;
  } while (startKey);
  return items;
}

export function templateWrite(item: TemplateItem): RepoWrite {
  return { put: item };
}

/** Marks one stored template DELETED. Fails the condition when the row is missing. */
export function markTemplateDeletedWrite(
  tid: string,
  accId: string,
  name: string,
  language: string,
  at: string,
): RepoWrite {
  return {
    update: tenantKeys.template(tid, accId, name, language),
    changes: { set: { status: 'DELETED', lastSyncAt: at } },
    condition: expr.attributeExists('pk'),
  };
}
