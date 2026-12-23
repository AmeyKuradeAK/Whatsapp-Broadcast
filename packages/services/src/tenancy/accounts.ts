// WhatsApp accounts after connection: read, disconnect, and the per-account Meta client. The
// client is built only here, from the vault-opened token, so a token never leaves this module.

import {
  type AccountItem,
  disconnectAccountWrite,
  getAccount,
  listAccounts as listAccountItems,
  releaseRouteWrite,
  routeKeys,
  type TenantContext,
} from '@wbsaas/db';
import {
  createMetaClient,
  type MetaAccountRef,
  type MetaClient,
  type MetaClientOptions,
} from '@wbsaas/meta';
import { resolveDeps, type ServiceDeps } from '../deps.ts';
import { AccountNotConnectedError, AccountNotFoundError } from '../errors.ts';
import { commitSensitive } from './audit.ts';
import { requireRole } from './roles.ts';

/** Graph settings without a token. The token comes from the vault for each account. */
export type GraphSettings = Omit<MetaClientOptions, 'tokenProvider'>;

export interface AccountMeta {
  readonly ref: MetaAccountRef;
  readonly client: MetaClient;
  readonly account: AccountItem;
}

export type AccountMetaResolver = (ctx: TenantContext, accountId: string) => Promise<AccountMeta>;

export async function listAccounts(deps: ServiceDeps, ctx: TenantContext): Promise<AccountItem[]> {
  return listAccountItems(deps.db.tenant(ctx));
}

export async function getAccountItem(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
): Promise<AccountItem> {
  const item = await getAccount(deps.db.tenant(ctx), accountId);
  if (!item) throw new AccountNotFoundError();
  return item;
}

/**
 * Resolves a connected account to its Meta reference and a client holding its token. Throws
 * AccountNotConnectedError when the token was removed or the account was disconnected.
 */
export function createAccountMeta(deps: ServiceDeps, graph: GraphSettings): AccountMetaResolver {
  return async (ctx, accountId) => {
    const account = await getAccountItem(deps, ctx, accountId);
    if (account.status !== 'connected' || !account.tokenRef) throw new AccountNotConnectedError();
    const token = await deps.vault.open(
      { tenantId: ctx.tenantId, accountId },
      {
        ciphertext: account.tokenRef.ciphertext,
        nonce: account.tokenRef.nonce,
        keyVersion: account.tokenRef.keyVersion,
      },
    );
    const client = createMetaClient({ ...graph, tokenProvider: () => token });
    return {
      ref: { phoneNumberId: account.phoneNumberId, wabaId: account.wabaId },
      client,
      account,
    };
  };
}

/**
 * Disconnects an account: removes the token ciphertext, marks it disconnected and frees both
 * routes. Owner only. The Meta app stays subscribed until the client removes it in WhatsApp.
 */
export async function disconnectAccount(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
): Promise<void> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner']);
  const account = await getAccountItem(deps, ctx, accountId);
  const keys = routeKeys(account.phoneNumberId, account.wabaId);
  await commitSensitive(
    resolved,
    ctx,
    { action: 'account.disconnect', target: accountId },
    {
      tenant: [disconnectAccountWrite(ctx.tenantId, accountId)],
      platform: [
        releaseRouteWrite(keys.phone, ctx.tenantId),
        releaseRouteWrite(keys.waba, ctx.tenantId),
      ],
    },
  );
}
