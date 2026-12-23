// Tenant lifecycle: create, read, suspend and resume, plus the per-tenant contact pepper.
// Creation is run by the operator (system actor) until the API exists.

import { randomBytes } from 'node:crypto';
import { tenantId as newTenantId } from '@wbsaas/core';
import {
  type Actor,
  createTenantWrite,
  getTenant,
  platformKeys,
  type TenantContext,
  type TenantItem,
  tenantContext,
  tenantKeys,
  tenantListingWrite,
} from '@wbsaas/db';
import { isoNow, resolveDeps, type ServiceDeps } from '../deps.ts';
import { InvalidInputError, TenantNotFoundError } from '../errors.ts';
import { commitSensitive } from './audit.ts';

/** Label used as the AAD account part when sealing the pepper. Not a WhatsApp account id. */
export const PEPPER_LABEL = 'tenant-pepper';
const PEPPER_BYTES = 32;
const COUNTRY_RE = /^[A-Z]{2}$/;
const DIAL_CODE_RE = /^\+\d{1,3}$/;

export interface NewTenantInput {
  readonly name: string;
  /** ISO 3166 alpha-2, for example "IN". */
  readonly country: string;
  /** Dial code with the plus sign, for example "+91". Used for national numbers in CSV. */
  readonly defaultCountryCode: string;
  /** IANA time zone, for example "Asia/Kolkata". */
  readonly timezone: string;
}

export function validTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Creates a tenant with sending off. Returns the new tenant id. */
export async function createTenant(
  deps: ServiceDeps,
  actor: Actor,
  input: NewTenantInput,
): Promise<{ tenantId: string }> {
  const resolved = resolveDeps(deps);
  const name = input.name.trim();
  if (name === '' || name.length > 120) throw new InvalidInputError('NAME');
  if (!COUNTRY_RE.test(input.country)) throw new InvalidInputError('COUNTRY');
  if (!DIAL_CODE_RE.test(input.defaultCountryCode)) throw new InvalidInputError('DIAL_CODE');
  if (!validTimeZone(input.timezone)) throw new InvalidInputError('TIMEZONE');

  const tid = newTenantId();
  const ctx = tenantContext({ tenantId: tid, actor });
  const now = isoNow(resolved.clock);
  const pepper = randomBytes(PEPPER_BYTES).toString('base64url');
  const sealed = await resolved.vault.seal({ tenantId: tid, accountId: PEPPER_LABEL }, pepper);

  const item: TenantItem = {
    ...tenantKeys.meta(tid),
    v: 1,
    t: 'tenant',
    name,
    status: 'active',
    country: input.country,
    defaultCountryCode: input.defaultCountryCode,
    timezone: input.timezone,
    pepper: sealed,
    sendingEnabled: false,
    createdAt: now,
  };
  await commitSensitive(
    resolved,
    ctx,
    { action: 'tenant.create', target: 'tenant' },
    {
      tenant: [createTenantWrite(item)],
      platform: [
        tenantListingWrite({
          ...platformKeys.tenantListing(tid),
          v: 1,
          t: 'tenant_listing',
          name,
          status: 'active',
          createdAt: now,
          accountCount: 0,
        }),
      ],
    },
  );
  return { tenantId: tid };
}

/** Reads the tenant item. Throws TenantNotFoundError when it does not exist. */
export async function getTenantItem(deps: ServiceDeps, ctx: TenantContext): Promise<TenantItem> {
  const item = await getTenant(deps.db.tenant(ctx));
  if (!item) throw new TenantNotFoundError();
  return item;
}

/** Suspend or resume a tenant. Sends stop while suspended (tenantCanSend). Audited. */
export async function setTenantStatus(
  deps: ServiceDeps,
  ctx: TenantContext,
  status: 'active' | 'suspended',
): Promise<void> {
  const resolved = resolveDeps(deps);
  const current = await getTenantItem(deps, ctx);
  if (current.status === status) return;
  await commitSensitive(
    resolved,
    ctx,
    { action: status === 'suspended' ? 'tenant.suspend' : 'tenant.resume', target: 'tenant' },
    {
      tenant: [{ update: tenantKeys.meta(ctx.tenantId), changes: { set: { status } } }],
      platform: [
        { update: platformKeys.tenantListing(ctx.tenantId), changes: { set: { status } } },
      ],
    },
  );
}

/** The tenant's contact-key pepper, opened from the sealed copy on the tenant item. */
export async function tenantPepper(deps: ServiceDeps, ctx: TenantContext): Promise<string> {
  const tenant = await getTenantItem(deps, ctx);
  return deps.vault.open({ tenantId: ctx.tenantId, accountId: PEPPER_LABEL }, tenant.pepper);
}
