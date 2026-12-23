// WhatsApp account items (T#<tid> / ACC#<accId>), one per connected phone number. The access
// token is never on this item in plain form: `tokenRef` holds only the vault ciphertext.

import type { EntityItem } from '../entities.ts';
import { expr } from '../expressions.ts';
import { tenantKeys } from '../keys.ts';
import type { RepoWrite, TenantRepo } from '../tenantRepo.ts';

export type AccountItem = EntityItem<'account'>;

export async function getAccount(
  tenant: TenantRepo,
  accId: string,
): Promise<AccountItem | undefined> {
  return (await tenant.get(tenantKeys.account(tenant.tenantId, accId))) as AccountItem | undefined;
}

export async function listAccounts(tenant: TenantRepo): Promise<AccountItem[]> {
  const prefix = tenantKeys.accountsPrefix(tenant.tenantId);
  const page = await tenant.query(prefix.pk, { skPrefix: prefix.skPrefix });
  return page.items as AccountItem[];
}

export function accountWrite(item: AccountItem): RepoWrite {
  return { put: item };
}

/** Removes the token ciphertext and marks the account disconnected. */
export function disconnectAccountWrite(tid: string, accId: string): RepoWrite {
  return {
    update: tenantKeys.account(tid, accId),
    changes: { set: { status: 'disconnected', webhookSubscribed: false }, remove: ['tokenRef'] },
    condition: expr.attributeExists('pk'),
  };
}
