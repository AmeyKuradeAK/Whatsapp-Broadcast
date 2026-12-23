// Webhook body parser. The envelope must match; each change is dispatched by `field`:
//   messages          -> validated against messagesValueSchema (invalid is reported, not thrown)
//   user_preferences  -> validated against userPreferencesValueSchema
//   anything else     -> `ignored`, the value is never read
// Issues name the paths that failed, never the values.
import { z } from 'zod';
import { type MessagesValue, messagesValueSchema } from './messages.ts';
import { type UserPreferencesValue, userPreferencesValueSchema } from './userPreferences.ts';

export const webhookEnvelopeSchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      id: z.string(),
      time: z.number().optional(),
      changes: z.array(z.object({ field: z.string(), value: z.unknown() })),
    }),
  ),
});

export type ChangeResult =
  | { readonly kind: 'messages'; readonly wabaId: string; readonly value: MessagesValue }
  | {
      readonly kind: 'user_preferences';
      readonly wabaId: string;
      readonly value: UserPreferencesValue;
    }
  | {
      readonly kind: 'invalid';
      readonly wabaId: string;
      readonly field: string;
      readonly issues: readonly string[];
    }
  | { readonly kind: 'ignored'; readonly wabaId: string; readonly field: string };

export type WebhookParse =
  | { readonly ok: true; readonly changes: readonly ChangeResult[] }
  | { readonly ok: false; readonly issues: readonly string[] };

function issuesOf(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.code}`);
}

function classify(wabaId: string, field: string, value: unknown): ChangeResult {
  if (field === 'messages') {
    const parsed = messagesValueSchema.safeParse(value);
    return parsed.success
      ? { kind: 'messages', wabaId, value: parsed.data }
      : { kind: 'invalid', wabaId, field, issues: issuesOf(parsed.error) };
  }
  if (field === 'user_preferences') {
    const parsed = userPreferencesValueSchema.safeParse(value);
    return parsed.success
      ? { kind: 'user_preferences', wabaId, value: parsed.data }
      : { kind: 'invalid', wabaId, field, issues: issuesOf(parsed.error) };
  }
  return { kind: 'ignored', wabaId, field };
}

/** Parses a webhook body that has already passed the signature check. */
export function parseWebhook(body: unknown): WebhookParse {
  const envelope = webhookEnvelopeSchema.safeParse(body);
  if (!envelope.success) {
    return { ok: false, issues: issuesOf(envelope.error) };
  }
  if (envelope.data.object !== 'whatsapp_business_account') {
    return { ok: false, issues: ['object: not whatsapp_business_account'] };
  }
  const changes: ChangeResult[] = [];
  for (const entry of envelope.data.entry) {
    for (const change of entry.changes) {
      changes.push(classify(entry.id, change.field, change.value));
    }
  }
  return { ok: true, changes };
}
