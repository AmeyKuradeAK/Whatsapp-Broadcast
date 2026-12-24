// Owner actions on sending: the per-tenant sending switch, the test-number allowlist, and a test
// send to an allowlisted number. The platform kill switch (SSM) still applies to every send.
import { isE164 } from '@wbsaas/core';
import { expr, type TenantContext, tenantKeys } from '@wbsaas/db';
import { categoryOf } from './campaigns.ts';
import { upsertContact } from './contacts.ts';
import { isoNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { InvalidInputError } from './errors.ts';
import { type SendOutcome, sendRecipient } from './send.ts';
import { getTemplateForSend } from './templates.ts';
import type { AccountMetaResolver } from './tenancy/accounts.ts';
import { commitSensitive } from './tenancy/audit.ts';
import { requireRole } from './tenancy/roles.ts';
import { getTenantItem } from './tenancy/tenants.ts';

export const MAX_TEST_RECIPIENTS = 5;

/** Turns sending on or off for the tenant. Owner only, audited. */
export async function setSendingEnabled(
  deps: ServiceDeps,
  ctx: TenantContext,
  enabled: boolean,
): Promise<void> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner']);
  await commitSensitive(
    resolved,
    ctx,
    { action: enabled ? 'sending.enable' : 'sending.disable', target: 'tenant' },
    {
      tenant: [
        { update: tenantKeys.meta(ctx.tenantId), changes: { set: { sendingEnabled: enabled } } },
      ],
    },
  );
}

/** Replaces the test-number allowlist. Owner only, audited. Numbers must be E.164. */
export async function setTestRecipients(
  deps: ServiceDeps,
  ctx: TenantContext,
  numbers: readonly string[],
): Promise<void> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner']);
  if (numbers.length > MAX_TEST_RECIPIENTS || !numbers.every((value) => isE164(value))) {
    throw new InvalidInputError('TEST_RECIPIENTS');
  }
  await commitSensitive(
    resolved,
    ctx,
    { action: 'sending.test_recipients', target: 'tenant', details: { count: numbers.length } },
    {
      tenant: [
        {
          update: tenantKeys.meta(ctx.tenantId),
          changes: { set: { testRecipients: [...numbers] } },
        },
      ],
    },
  );
}

export type SendTestResult =
  | { readonly kind: 'refused'; readonly reason: 'outbound_disabled' | 'number_not_allowlisted' }
  | { readonly kind: 'sent'; readonly campaignId: string; readonly outcome: SendOutcome };

export interface SendTestInput {
  readonly accountId: string;
  /** E.164. Must be on the tenant's test-number allowlist. */
  readonly toE164: string;
  readonly templateName: string;
  readonly language: string;
}

/**
 * Sends one approved template to an allowlisted number through the campaign send path. The test
 * runs as a one-recipient campaign, so its writes match a real send. The test number's opt-in is
 * recorded with source "test_allowlist": the owner controls those numbers.
 */
export async function sendTest(
  deps: ServiceDeps,
  ctx: TenantContext,
  resolve: AccountMetaResolver,
  input: SendTestInput,
): Promise<SendTestResult> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  if (!(await resolved.outboundEnabled())) return { kind: 'refused', reason: 'outbound_disabled' };
  const tenantItem = await getTenantItem(deps, ctx);
  if (!(tenantItem.testRecipients ?? []).includes(input.toE164)) {
    return { kind: 'refused', reason: 'number_not_allowlisted' };
  }
  const template = await getTemplateForSend(
    deps,
    ctx,
    input.accountId,
    input.templateName,
    input.language,
  );
  const tenant = deps.db.tenant(ctx);
  const { contactKey } = await upsertContact(deps, ctx, { phoneE164: input.toE164 });
  const now = isoNow(resolved.clock);
  await tenant.update(tenantKeys.contact(ctx.tenantId, contactKey), {
    set: {
      optIn: {
        status: 'opted_in',
        source: 'test_allowlist',
        at: now,
        categories: ['marketing', 'utility', 'authentication'],
      },
    },
  });
  const campaignId = resolved.newId();
  await tenant.transact([
    {
      put: {
        ...tenantKeys.campaign(ctx.tenantId, campaignId),
        v: 1,
        t: 'campaign',
        name: 'Test send',
        accId: input.accountId,
        template: { name: input.templateName, language: template.language },
        segment: '{"all":[{"field":"optIn","op":"has","value":"utility"}]}',
        status: 'running',
        accepted: 0,
        sent: 0,
        delivered: 0,
        read: 0,
        failed: 0,
        skipped: 0,
        cursor: 0,
        total: 1,
        createdBy: ctx.actor.id,
        createdAt: now,
      },
      condition: expr.attributeNotExists('pk'),
    },
    {
      put: {
        ...tenantKeys.recipient(ctx.tenantId, campaignId, 1),
        v: 1,
        t: 'recipient',
        contactKey,
        state: 'queued',
        attempts: 0,
        errors: [],
      },
      condition: expr.attributeNotExists('pk'),
    },
  ]);
  const outcome = await sendRecipient(deps, ctx, resolve, {
    campaignId,
    seq: 1,
    accountId: input.accountId,
    templateName: input.templateName,
    language: template.language,
    category: categoryOf(template.category),
  });
  await tenant.update(tenantKeys.campaign(ctx.tenantId, campaignId), {
    set: { status: 'completed' },
  });
  return { kind: 'sent', campaignId, outcome };
}
