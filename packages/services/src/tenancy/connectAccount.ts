// Connect by paste. The owner pastes a WhatsApp Business account ID and an access token. Embedded
// Signup and Coexistence are not built (future scope). Order of work:
//   1. validate the ids and the token shape (no call yet)
//   2. list the phone numbers on the account with the pasted token (Meta checks the token and WABA)
//   3. pick the number (one number connects automatically; more than one needs a choice)
//   4. seal the token with the vault, before anything is written
//   5. one transaction: account item, plus ROUTE items for the number and the WABA
//   6. subscribe the app to the WABA. If that fails, the account stays connected with
//      webhookSubscribed false and the owner gets a notification.
// Phone details (quality, limit tier, verified name) come from the step 2 listing, which asks for
// the same fields as the single-number read, so there is no second call.
// The token is never logged, returned or put in an error message.

import { maskPhone } from '@wbsaas/core';
import {
  type AccountItem,
  accountWrite,
  claimRouteWrite,
  routeKeys,
  type TenantContext,
  TransactionConditionFailedError,
  tenantKeys,
} from '@wbsaas/db';
import {
  createMetaClient,
  listPhoneNumbers,
  type MetaAccountRef,
  MetaApiError,
  type MetaClient,
  type PhoneNumberDetails,
  subscribeApp,
} from '@wbsaas/meta';
import { isoNow, resolveDeps, type ServiceDeps } from '../deps.ts';
import {
  InvalidInputError,
  NoPhoneNumbersError,
  NumberAlreadyConnectedError,
  PhoneNumberChoiceRequiredError,
  PhoneNumberNotOnWabaError,
  ServiceDisabledError,
  TokenInvalidError,
  WabaNotAccessibleError,
} from '../errors.ts';
import type { GraphSettings } from './accounts.ts';
import { commitSensitive } from './audit.ts';
import { notify } from './notifications.ts';
import { requireRole } from './roles.ts';
import { getTenantItem } from './tenants.ts';

export interface ConnectInput {
  /** WhatsApp Business account (Messaging account) ID, digits only. */
  readonly wabaId: string;
  /** Access token pasted by the owner. Never stored in plain text. */
  readonly accessToken: string;
  /** Needed only when the WABA has more than one number and the owner has picked one. */
  readonly phoneNumberId?: string;
}

export interface ConnectedAccount {
  readonly accountId: string;
  readonly phoneNumberId: string;
  readonly wabaId: string;
  readonly displayNumber: string | null;
  readonly verifiedName: string | null;
  readonly qualityRating: AccountItem['qualityRating'];
  readonly messagingLimit: string;
  readonly webhookSubscribed: boolean;
}

const ID_RE = /^\d{5,20}$/;
const TOKEN_MAX = 1024;
const QUALITY_VALUES: readonly AccountItem['qualityRating'][] = [
  'GREEN',
  'YELLOW',
  'RED',
  'UNKNOWN',
];

function qualityOf(value: string | null): AccountItem['qualityRating'] {
  const upper = (value ?? '').toUpperCase();
  return QUALITY_VALUES.find((candidate) => candidate === upper) ?? 'UNKNOWN';
}

/** A token problem (190 or HTTP 401) becomes TOKEN_INVALID. Any other Meta refusal is a WABA problem. */
function mapListError(error: unknown): Error {
  if (error instanceof MetaApiError) {
    if (error.status === 401 || error.code === 190) return new TokenInvalidError();
    return new WabaNotAccessibleError();
  }
  return error instanceof Error ? error : new Error('Meta call failed');
}

export async function connectAccount(
  deps: ServiceDeps,
  ctx: TenantContext,
  input: ConnectInput,
  graph: GraphSettings,
): Promise<ConnectedAccount> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner']);
  const tenant = await getTenantItem(deps, ctx);
  if (tenant.status !== 'active') throw new ServiceDisabledError('accounts');

  const wabaId = input.wabaId.trim();
  if (!ID_RE.test(wabaId)) throw new InvalidInputError('WABA_ID');
  const token = input.accessToken.trim();
  if (token === '' || token.length > TOKEN_MAX || /\s/.test(token)) {
    throw new InvalidInputError('ACCESS_TOKEN');
  }
  if (input.phoneNumberId !== undefined && !ID_RE.test(input.phoneNumberId)) {
    throw new InvalidInputError('PHONE_NUMBER_ID');
  }

  const client: MetaClient = createMetaClient({ ...graph, tokenProvider: () => token });
  // The listing call reads only the WABA id. The phone number id in this reference is not used.
  const probe: MetaAccountRef = { phoneNumberId: input.phoneNumberId ?? wabaId, wabaId };
  let phones: PhoneNumberDetails[];
  try {
    phones = await listPhoneNumbers(client, probe);
  } catch (error) {
    throw mapListError(error);
  }
  if (phones.length === 0) throw new NoPhoneNumbersError();

  let chosen: PhoneNumberDetails | undefined;
  if (input.phoneNumberId !== undefined) {
    chosen = phones.find((phone) => phone.id === input.phoneNumberId);
    if (!chosen) throw new PhoneNumberNotOnWabaError();
  } else if (phones.length === 1) {
    chosen = phones[0];
  } else {
    throw new PhoneNumberChoiceRequiredError(
      phones.map((phone) => ({
        phoneNumberId: phone.id,
        displayNumber: maskPhone(phone.displayPhoneNumber),
      })),
    );
  }
  if (!chosen) throw new NoPhoneNumbersError();

  const accountId = `acc_${chosen.id}`;
  const now = isoNow(resolved.clock);
  const sealed = await resolved.vault.seal({ tenantId: ctx.tenantId, accountId }, token);
  const routes = routeKeys(chosen.id, wabaId);
  const account: AccountItem = {
    ...tenantKeys.account(ctx.tenantId, accountId),
    v: 1,
    t: 'account',
    accountId,
    wabaId,
    phoneNumberId: chosen.id,
    status: 'connected',
    displayNumber: chosen.displayPhoneNumber,
    verifiedName: chosen.verifiedName,
    qualityRating: qualityOf(chosen.qualityRating),
    messagingLimit: chosen.messagingLimitTier ?? 'UNKNOWN',
    webhookSubscribed: false,
    tokenRef: {
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      keyVersion: sealed.keyVersion,
      issuedAt: now,
      expiresAt: null,
      status: 'active',
    },
    circuitOpen: false,
    circuitReason: null,
    circuitCode: null,
    circuitAt: null,
    circuitBy: null,
    createdAt: now,
  };

  try {
    await commitSensitive(
      resolved,
      ctx,
      { action: 'account.connect', target: accountId },
      {
        tenant: [accountWrite(account)],
        platform: [
          claimRouteWrite(routes.phone, ctx.tenantId, accountId),
          claimRouteWrite(routes.waba, ctx.tenantId, accountId),
        ],
      },
    );
  } catch (error) {
    // The only conditions in this transaction are the two route claims.
    if (error instanceof TransactionConditionFailedError) throw new NumberAlreadyConnectedError();
    throw error;
  }

  const subscribed = await subscribeOrNotify(deps, ctx, client, probe, accountId);
  return {
    accountId,
    phoneNumberId: chosen.id,
    wabaId,
    displayNumber: chosen.displayPhoneNumber,
    verifiedName: chosen.verifiedName,
    qualityRating: account.qualityRating,
    messagingLimit: account.messagingLimit,
    webhookSubscribed: subscribed,
  };
}

async function subscribeOrNotify(
  deps: ServiceDeps,
  ctx: TenantContext,
  client: MetaClient,
  ref: MetaAccountRef,
  accountId: string,
): Promise<boolean> {
  let subscribed = false;
  try {
    subscribed = await subscribeApp(client, ref);
  } catch {
    subscribed = false;
  }
  if (subscribed) {
    await deps.db.tenant(ctx).update(tenantKeys.account(ctx.tenantId, accountId), {
      set: { webhookSubscribed: true },
    });
    return true;
  }
  await notify(deps, ctx, {
    kind: 'webhook_subscribe_failed',
    text: 'WhatsApp is connected, but the app could not subscribe to message updates. Retry from the account page.',
  });
  return false;
}
