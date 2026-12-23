// Tenant settings item (T#<tid> / META) and the platform listing row (PLATFORM / TENANT#<tid>).
// Repos take a repo that is already scoped (db.tenant(ctx) or db.platform()); they never build a
// client of their own.

import type { EntityItem } from '../entities.ts';
import { expr } from '../expressions.ts';
import { platformKeys, tenantKeys } from '../keys.ts';
import type { PlatformRepo, RepoWrite, TenantRepo } from '../tenantRepo.ts';

export type TenantItem = EntityItem<'tenant'>;
export type TenantListingItem = EntityItem<'tenant_listing'>;

export async function getTenant(repo: TenantRepo): Promise<TenantItem | undefined> {
  const item = await repo.get(tenantKeys.meta(repo.tenantId));
  return item as TenantItem | undefined;
}

/** Write that creates the tenant item only when it does not exist yet. */
export function createTenantWrite(item: TenantItem): RepoWrite {
  return { put: item, condition: expr.attributeNotExists('pk') };
}

export function tenantListingWrite(item: TenantListingItem): RepoWrite {
  return { put: item };
}

/** Sets the tenant status (active, suspended, closed). Used by suspend and resume. */
export function setTenantStatusWrite(tid: string, status: TenantItem['status']): RepoWrite {
  return {
    update: tenantKeys.meta(tid),
    changes: { set: { status } },
    condition: expr.attributeExists('pk'),
  };
}

/** Platform listing key for a tenant, for writes done through db.platform(). */
export function tenantListingKey(tid: string) {
  return platformKeys.tenantListing(tid);
}

export function getTenantListing(platform: PlatformRepo, tid: string) {
  return platform.get(platformKeys.tenantListing(tid)) as Promise<TenantListingItem | undefined>;
}
