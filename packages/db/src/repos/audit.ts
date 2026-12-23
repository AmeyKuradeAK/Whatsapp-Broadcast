// Audit rows (T#<tid> / AUD#<epoch10>#<ulid>, 400 day TTL). A sensitive action writes its audit
// row in the same transaction as its change, so the change cannot commit without the row.

import type { EntityItem } from '../entities.ts';
import { tenantKeys } from '../keys.ts';
import type { RepoWrite, TenantRepo } from '../tenantRepo.ts';

export type AuditItem = EntityItem<'audit'>;

export const AUDIT_TTL_SECONDS = 400 * 24 * 60 * 60;

export interface AuditInput {
  tid: string;
  epochSeconds: number;
  ulid: string;
  actor: string;
  action: string;
  target: string;
  requestId: string;
  details: Record<string, string | number | boolean>;
}

export function auditWrite(input: AuditInput): RepoWrite {
  const key = tenantKeys.audit(input.tid, input.epochSeconds, input.ulid);
  const item: AuditItem = {
    ...key,
    v: 1,
    t: 'audit',
    actor: input.actor,
    action: input.action,
    target: input.target,
    requestId: input.requestId,
    details: input.details,
    ttl: input.epochSeconds + AUDIT_TTL_SECONDS,
  };
  return { put: item };
}

export async function listAudit(tenant: TenantRepo, limit = 50): Promise<AuditItem[]> {
  const page = await tenant.query(tenantKeys.meta(tenant.tenantId).pk, {
    skPrefix: 'AUD#',
    forward: false,
    limit,
  });
  return page.items as AuditItem[];
}
