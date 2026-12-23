// Membership of one user in one tenant. Two rows are written together: the platform row
// (USER#<sub> / MEM#<tid>, read at sign-in) and the tenant member row (T#<tid> / MEM#<sub>).
// Roles are `owner` and `member`.

import type { EntityItem } from '../entities.ts';
import { platformKeys, tenantKeys } from '../keys.ts';
import type { PlatformRepo, RepoWrite, TenantRepo } from '../tenantRepo.ts';

export type MembershipItem = EntityItem<'membership'>;
export type MemberItem = EntityItem<'member'>;
export type Role = MembershipItem['role'];

export async function getMembership(
  platform: PlatformRepo,
  sub: string,
  tid: string,
): Promise<MembershipItem | undefined> {
  return (await platform.get(platformKeys.membership(sub, tid))) as MembershipItem | undefined;
}

export async function getMember(tenant: TenantRepo, sub: string): Promise<MemberItem | undefined> {
  return (await tenant.get(tenantKeys.member(tenant.tenantId, sub))) as MemberItem | undefined;
}

/** Both membership rows for one user and tenant, as writes for one transaction. */
export function membershipWrites(input: {
  sub: string;
  tid: string;
  role: Role;
  addedAt: string;
}): { platform: RepoWrite; tenant: RepoWrite } {
  const membership = platformKeys.membership(input.sub, input.tid);
  const member = tenantKeys.member(input.tid, input.sub);
  return {
    platform: {
      put: { ...membership, v: 1, t: 'membership', tid: input.tid, role: input.role },
    },
    tenant: {
      put: { ...member, v: 1, t: 'member', role: input.role, addedAt: input.addedAt },
    },
  };
}
