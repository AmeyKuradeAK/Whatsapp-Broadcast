// Message template list, create and delete, scoped to one Messaging account.
import { z } from 'zod';
import type { MetaClient } from './client.ts';
import { accountPaths, type MetaAccountRef } from './paths.ts';
import { parseResponse } from './responses.ts';

export interface TemplateSummary {
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly category: string;
  readonly status: string;
  readonly components: readonly unknown[];
}

export interface TemplatePage {
  readonly templates: readonly TemplateSummary[];
  /** Value for the `after` query parameter of the next page, or null on the last page. */
  readonly nextAfter: string | null;
}

export interface TemplateSpec {
  readonly name: string;
  readonly language: string;
  readonly category: string;
  readonly components?: readonly unknown[];
}

const templateSchema = z.object({
  id: z.string(),
  name: z.string(),
  language: z.string(),
  category: z.string(),
  status: z.string(),
  components: z.array(z.unknown()).optional(),
});

const pageSchema = z.object({
  data: z.array(templateSchema),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: z.string().optional() }).optional(),
    })
    .optional(),
});

const createdSchema = z.object({
  id: z.string(),
  status: z.string(),
  category: z.string().optional(),
});

const successSchema = z.object({ success: z.boolean() });

export async function listTemplatesPage(
  client: MetaClient,
  ref: MetaAccountRef,
  options: { readonly limit?: number; readonly after?: string; readonly name?: string } = {},
): Promise<TemplatePage> {
  const path = accountPaths(ref).templates();
  const query: Record<string, string> = {};
  if (options.limit !== undefined) query['limit'] = String(options.limit);
  if (options.after !== undefined) query['after'] = options.after;
  if (options.name !== undefined) query['name'] = options.name;
  const raw = await client.request(ref, { method: 'GET', path, query });
  const page = parseResponse(pageSchema, raw, path);
  const hasNext = page.paging?.next !== undefined;
  return {
    templates: page.data.map((template) => ({
      ...template,
      components: template.components ?? [],
    })),
    nextAfter: hasNext ? (page.paging?.cursors?.after ?? null) : null,
  };
}

/** Follows the `after` cursor until the last page. `maxPages` stops a loop that never ends. */
export async function listAllTemplates(
  client: MetaClient,
  ref: MetaAccountRef,
  options: { readonly pageSize?: number; readonly maxPages?: number } = {},
): Promise<TemplateSummary[]> {
  const maxPages = options.maxPages ?? 100;
  const all: TemplateSummary[] = [];
  let after: string | undefined;
  for (let pages = 0; pages < maxPages; pages += 1) {
    const page = await listTemplatesPage(client, ref, {
      limit: options.pageSize ?? 25,
      ...(after !== undefined ? { after } : {}),
    });
    all.push(...page.templates);
    if (page.nextAfter === null || page.nextAfter === after) {
      return all;
    }
    after = page.nextAfter;
  }
  throw new Error(`Template listing did not finish within ${maxPages} pages`);
}

export async function createTemplate(
  client: MetaClient,
  ref: MetaAccountRef,
  spec: TemplateSpec,
): Promise<{ readonly id: string; readonly status: string; readonly category: string | null }> {
  const path = accountPaths(ref).templates();
  const body: Record<string, unknown> = {
    name: spec.name,
    language: spec.language,
    category: spec.category,
  };
  if (spec.components !== undefined) {
    body['components'] = spec.components;
  }
  const raw = await client.request(ref, { method: 'POST', path, body });
  const created = parseResponse(createdSchema, raw, path);
  return { id: created.id, status: created.status, category: created.category ?? null };
}

export async function deleteTemplate(
  client: MetaClient,
  ref: MetaAccountRef,
  name: string,
): Promise<boolean> {
  const path = accountPaths(ref).templates();
  const raw = await client.request(ref, { method: 'DELETE', path, query: { name } });
  return parseResponse(successSchema, raw, path).success;
}
