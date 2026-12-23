// Message sends. Template sends return the wamid and the pacing status (`message_status`).
// Meta documents `held_for_quality_assessment` for a paced template: the message is accepted, will
// be sent or dropped later, and must never be resent (plan section 2.1 M12).
import { isHeldForQualityAssessment } from '@wbsaas/core';
import { z } from 'zod';
import type { MetaClient } from './client.ts';
import { accountPaths, type MetaAccountRef } from './paths.ts';
import { parseResponse } from './responses.ts';

/** Who gets the message: a phone number (`to`) or a business-scoped user ID (`recipient`). */
export type MessageRecipient =
  | { readonly phone: string; readonly bsuid?: undefined }
  | { readonly bsuid: string; readonly phone?: undefined };

export interface TemplateSendInput {
  readonly recipient: MessageRecipient;
  readonly templateName: string;
  readonly language: string;
  readonly components?: readonly unknown[];
  readonly bizOpaqueCallbackData?: string;
}

export interface TemplateSendResult {
  readonly wamid: string;
  /** Raw `message_status` from Meta, or null when the field is absent. */
  readonly messageStatus: string | null;
  /** True when Meta held the message for quality assessment. Keep it `accepted`; never resend. */
  readonly held: boolean;
  readonly contacts: readonly {
    readonly input?: string | undefined;
    readonly waId?: string | undefined;
    readonly userId?: string | undefined;
  }[];
}

const sendResponseSchema = z.object({
  messages: z.array(z.object({ id: z.string(), message_status: z.string().optional() })).min(1),
  contacts: z
    .array(
      z.object({
        input: z.string().optional(),
        wa_id: z.string().optional(),
        user_id: z.string().optional(),
      }),
    )
    .optional(),
});

function recipientFields(recipient: MessageRecipient): Record<string, string> {
  return recipient.phone !== undefined ? { to: recipient.phone } : { recipient: recipient.bsuid };
}

/** POST a ready-made payload to the account's messages path. The response is returned unchanged. */
export function postMessage(
  client: MetaClient,
  ref: MetaAccountRef,
  payload: Record<string, unknown>,
): Promise<unknown> {
  return client.request(ref, { method: 'POST', path: accountPaths(ref).messages(), body: payload });
}

/** Plain text message (used for the single opt-out confirmation). */
export function sendText(
  client: MetaClient,
  ref: MetaAccountRef,
  input: {
    readonly recipient: MessageRecipient;
    readonly body: string;
    readonly previewUrl?: boolean;
  },
): Promise<unknown> {
  return postMessage(client, ref, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    ...recipientFields(input.recipient),
    type: 'text',
    text: { preview_url: input.previewUrl ?? false, body: input.body },
  });
}

export async function sendTemplate(
  client: MetaClient,
  ref: MetaAccountRef,
  input: TemplateSendInput,
): Promise<TemplateSendResult> {
  const template: Record<string, unknown> = {
    name: input.templateName,
    language: { code: input.language },
  };
  if (input.components !== undefined && input.components.length > 0) {
    template['components'] = input.components;
  }
  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    ...recipientFields(input.recipient),
    type: 'template',
    template,
  };
  if (input.bizOpaqueCallbackData !== undefined && input.bizOpaqueCallbackData.length > 0) {
    payload['biz_opaque_callback_data'] = input.bizOpaqueCallbackData;
  }
  const raw = await postMessage(client, ref, payload);
  const response = parseResponse(sendResponseSchema, raw, accountPaths(ref).messages());
  const first = response.messages[0];
  const messageStatus = first?.message_status ?? null;
  return {
    wamid: first?.id ?? '',
    messageStatus,
    held: isHeldForQualityAssessment(messageStatus),
    contacts: (response.contacts ?? []).map((contact) => ({
      input: contact.input,
      waId: contact.wa_id,
      userId: contact.user_id,
    })),
  };
}
