// Suppression log rows (T#<tid> / SUP#<contactKey>#<epoch10>). One row per suppression, kept for
// audit. The current state lives on the contact item (optOut), not here.

import type { EntityItem } from '../entities.ts';
import { tenantKeys } from '../keys.ts';
import type { RepoWrite, TenantRepo } from '../tenantRepo.ts';

export type SuppressionItem = EntityItem<'suppression'>;

export function suppressionWrite(input: {
  tid: string;
  contactKey: string;
  epochSeconds: number;
  reason: string;
  source: string;
  category: 'all' | 'marketing';
  actor: string;
  at: string;
}): RepoWrite {
  const item: SuppressionItem = {
    ...tenantKeys.suppression(input.tid, input.contactKey, input.epochSeconds),
    v: 1,
    t: 'suppression',
    reason: input.reason,
    source: input.source,
    category: input.category,
    actor: input.actor,
    at: input.at,
  };
  return { put: item };
}

export async function listSuppressions(tenant: TenantRepo, limit = 50): Promise<SuppressionItem[]> {
  const prefix = tenantKeys.suppressionsPrefix(tenant.tenantId);
  const page = await tenant.query(prefix.pk, { skPrefix: prefix.skPrefix, limit });
  return page.items as SuppressionItem[];
}
