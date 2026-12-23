// Adds a user to a tenant with a role. Invites and the Team screen are not built: the operator
// script adds the first owner. Writes the user profile, both membership rows and an audit row in
// one transaction.

import {
  type Actor,
  getTenant,
  membershipWrites,
  platformKeys,
  type Role,
  tenantContext,
  userWrite,
} from '@wbsaas/db';
import { isoNow, resolveDeps, type ServiceDeps } from '../deps.ts';
import { InvalidInputError, TenantNotFoundError } from '../errors.ts';
import { commitSensitive } from './audit.ts';

export interface AddMemberInput {
  readonly tenantId: string;
  /** Cognito user id (sub). */
  readonly sub: string;
  readonly email: string;
  readonly name: string;
  readonly role: Role;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function addMember(
  deps: ServiceDeps,
  actor: Actor,
  input: AddMemberInput,
): Promise<void> {
  const resolved = resolveDeps(deps);
  if (!EMAIL_RE.test(input.email) || input.email.length > 254) throw new InvalidInputError('EMAIL');
  if (input.name.trim() === '' || input.name.length > 120) throw new InvalidInputError('NAME');
  const ctx = tenantContext({ tenantId: input.tenantId, actor });
  const tenant = await getTenant(deps.db.tenant(ctx));
  if (!tenant) throw new TenantNotFoundError();

  const rows = membershipWrites({
    sub: input.sub,
    tid: input.tenantId,
    role: input.role,
    addedAt: isoNow(resolved.clock),
  });
  await commitSensitive(
    resolved,
    ctx,
    { action: 'member.add', target: input.role, details: { role: input.role } },
    {
      tenant: [rows.tenant],
      platform: [
        userWrite({
          ...platformKeys.user(input.sub),
          v: 1,
          t: 'user',
          email: input.email,
          name: input.name.trim(),
          platformAdmin: false,
          status: 'active',
        }),
        rows.platform,
      ],
    },
  );
}
