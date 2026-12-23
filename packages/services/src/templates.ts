// Message templates, scoped to one WhatsApp account. A sync for one account never marks another
// account's rows DELETED. A spec is validated before any call to Meta. Image headers and template
// webhook events are not built. Only an APPROVED template can be sent.

import {
  type BuiltTemplate,
  extractVariables,
  normalizeLanguage,
  validateTemplateSpec,
} from '@wbsaas/core';
import {
  getTemplate,
  ItemValidationError,
  listTemplatesOfAccount,
  type TemplateItem,
  type TenantContext,
  tenantKeys,
} from '@wbsaas/db';
import {
  createTemplate as createRemote,
  deleteTemplate as deleteRemote,
  listAllTemplates,
  type TemplateSummary,
} from '@wbsaas/meta';
import { isoNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { TemplateInvalidError, TemplateNotApprovedError, TemplateNotFoundError } from './errors.ts';
import type { AccountMetaResolver } from './tenancy/accounts.ts';
import { notify } from './tenancy/notifications.ts';
import { requireRole } from './tenancy/roles.ts';

/** Statuses that need the owner's attention. A change into one of them sends a notification. */
export const ALERT_TEMPLATE_STATUSES: readonly string[] = ['PAUSED', 'DISABLED', 'REJECTED'];

export interface SyncResult {
  readonly synced: number;
  readonly markedDeleted: number;
  /** Listed by Meta but not storable (for example an unexpected name). Counted, not stored. */
  readonly skipped: number;
}

export interface TemplateView {
  readonly accountId: string;
  readonly name: string;
  readonly language: string;
  readonly category: string;
  readonly status: string;
  readonly parameterFormat: TemplateItem['parameterFormat'];
  readonly metaId: string | null;
  readonly lastSyncAt: string;
}

function keyOf(name: string, language: string): string {
  return `${name}\u0000${language}`;
}

/** NAMED when any placeholder in the text is a name, POSITIONAL otherwise. */
function parameterFormatOf(components: readonly unknown[]): TemplateItem['parameterFormat'] {
  const names = components.flatMap((component) => {
    const text =
      typeof component === 'object' && component !== null
        ? (component as { text?: unknown }).text
        : undefined;
    return typeof text === 'string' ? extractVariables(text) : [];
  });
  return names.every((name) => /^\d+$/.test(name)) ? 'POSITIONAL' : 'NAMED';
}

function toView(accountId: string, item: TemplateItem): TemplateView {
  return {
    accountId,
    name: item.name,
    language: item.language,
    category: item.category,
    status: item.status,
    parameterFormat: item.parameterFormat,
    metaId: item.metaId ?? null,
    lastSyncAt: item.lastSyncAt,
  };
}

async function notifyStatusChange(
  deps: ServiceDeps,
  ctx: TenantContext,
  name: string,
  language: string,
  status: string,
  previous: string | null,
): Promise<void> {
  if (status === previous || !ALERT_TEMPLATE_STATUSES.includes(status)) return;
  await notify(deps, ctx, {
    kind: 'template_status',
    text: `Template ${name} (${language}) is now ${status}.`,
  });
}

/**
 * Pulls every template of the account from Meta. Upserts each one by (name, language). Marks the
 * account's stored templates that Meta no longer lists as DELETED. Other accounts are not read.
 */
export async function syncTemplates(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
  resolve: AccountMetaResolver,
): Promise<SyncResult> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  const { client, ref } = await resolve(ctx, accountId);
  const remote: TemplateSummary[] = await listAllTemplates(client, ref);

  const tenant = deps.db.tenant(ctx);
  const at = isoNow(resolved.clock);
  const stored = await listTemplatesOfAccount(tenant, accountId);
  const previousStatus = new Map(stored.map((row) => [keyOf(row.name, row.language), row.status]));
  const seen = new Set<string>();
  let synced = 0;
  let skipped = 0;

  for (const template of remote) {
    const language = normalizeLanguage(template.language);
    const key = keyOf(template.name, language);
    const row: TemplateItem = {
      ...tenantKeys.template(ctx.tenantId, accountId, template.name, language),
      v: 1,
      t: 'template',
      accId: accountId,
      name: template.name,
      language,
      status: template.status,
      category: template.category,
      parameterFormat: parameterFormatOf(template.components),
      components: [...template.components],
      metaId: template.id,
      lastSyncAt: at,
    };
    try {
      await tenant.put(row);
    } catch (error) {
      if (error instanceof ItemValidationError) {
        skipped += 1;
        continue;
      }
      throw error;
    }
    seen.add(key);
    synced += 1;
    await notifyStatusChange(
      deps,
      ctx,
      template.name,
      language,
      template.status,
      previousStatus.get(key) ?? null,
    );
  }

  let markedDeleted = 0;
  for (const row of stored) {
    if (seen.has(keyOf(row.name, row.language)) || row.status === 'DELETED') continue;
    await tenant.update(tenantKeys.template(ctx.tenantId, accountId, row.name, row.language), {
      set: { status: 'DELETED', lastSyncAt: at },
    });
    markedDeleted += 1;
  }
  return { synced, markedDeleted, skipped };
}

/** Validates the spec, submits it to Meta, and stores it locally as submitted. */
export async function createTemplate(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
  spec: unknown,
  resolve: AccountMetaResolver,
): Promise<TemplateView> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  const checked = validateTemplateSpec(spec);
  if (!checked.ok) throw new TemplateInvalidError(checked.error.code);
  const built: BuiltTemplate = checked.value;

  const { client, ref } = await resolve(ctx, accountId);
  const created = await createRemote(client, ref, {
    name: built.name,
    language: built.language,
    category: built.category,
    components: built.components,
  });
  const row: TemplateItem = {
    ...tenantKeys.template(ctx.tenantId, accountId, built.name, built.language),
    v: 1,
    t: 'template',
    accId: accountId,
    name: built.name,
    language: built.language,
    status: created.status,
    category: created.category ?? built.category,
    parameterFormat: built.parameterFormat,
    components: [...built.components],
    metaId: created.id,
    lastSyncAt: isoNow(resolved.clock),
  };
  await deps.db.tenant(ctx).put(row);
  return toView(accountId, row);
}

/**
 * Deletes a template at Meta (every language of that name) and marks this account's copies
 * DELETED. Returns whether Meta reported success.
 */
export async function deleteTemplate(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
  name: string,
  resolve: AccountMetaResolver,
): Promise<boolean> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  const { client, ref } = await resolve(ctx, accountId);
  const removed = await deleteRemote(client, ref, name);
  if (!removed) return false;

  const tenant = deps.db.tenant(ctx);
  const at = isoNow(resolved.clock);
  for (const row of await listTemplatesOfAccount(tenant, accountId)) {
    if (row.name !== name || row.status === 'DELETED') continue;
    await tenant.update(tenantKeys.template(ctx.tenantId, accountId, row.name, row.language), {
      set: { status: 'DELETED', lastSyncAt: at },
    });
  }
  return true;
}

/** Stored templates of one account. DELETED rows are included so the dashboard can show them. */
export async function listTemplates(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
): Promise<TemplateView[]> {
  await requireRole(resolveDeps(deps), ctx, ['owner', 'member']);
  const rows = await listTemplatesOfAccount(deps.db.tenant(ctx), accountId);
  return rows.map((row) => toView(accountId, row));
}

/**
 * The stored template for a send. The send path (worker, later task) calls this without a role
 * check. Throws when the template is missing or not APPROVED.
 */
export async function getTemplateForSend(
  deps: ServiceDeps,
  ctx: TenantContext,
  accountId: string,
  name: string,
  language: string,
): Promise<TemplateItem> {
  const row = await getTemplate(deps.db.tenant(ctx), accountId, name, normalizeLanguage(language));
  if (!row) throw new TemplateNotFoundError();
  if (row.status !== 'APPROVED') throw new TemplateNotApprovedError();
  return row;
}
