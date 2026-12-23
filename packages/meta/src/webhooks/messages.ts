// `messages` webhook field: inbound messages and outgoing message statuses (Meta reference,
// checked 2026-12-24). Users are identified by BSUID as well as phone number. A username-only user
// has no `from` and no `wa_id`, so a message needs `from` or `from_user_id` (checked here).
// Message types other than text and button parse with their base fields only; their content is
// kept out of the schema on purpose.
import { z } from 'zod';

const metadataSchema = z.object({
  display_phone_number: z.string().optional(),
  phone_number_id: z.string(),
});

const contactSchema = z.object({
  wa_id: z.string().optional(),
  user_id: z.string().optional(),
  parent_user_id: z.string().optional(),
  profile: z.object({ name: z.string().optional(), username: z.string().optional() }).optional(),
});

const errorSchema = z.object({
  code: z.number(),
  title: z.string().optional(),
  message: z.string().optional(),
  error_data: z.object({ details: z.string().optional() }).optional(),
});

export const inboundMessageSchema = z
  .object({
    id: z.string(),
    timestamp: z.string(),
    type: z.string(),
    from: z.string().optional(),
    from_user_id: z.string().optional(),
    from_parent_user_id: z.string().optional(),
    text: z.object({ body: z.string() }).optional(),
    button: z.object({ payload: z.string(), text: z.string() }).optional(),
  })
  .refine((message) => message.from !== undefined || message.from_user_id !== undefined, {
    message: 'sender identity missing: from or from_user_id',
  });

export const statusSchema = z.object({
  id: z.string(),
  status: z.string(),
  timestamp: z.string(),
  recipient_id: z.string().optional(),
  recipient_user_id: z.string().optional(),
  recipient_parent_user_id: z.string().optional(),
  errors: z.array(errorSchema).optional(),
});

export const messagesValueSchema = z.object({
  messaging_product: z.string(),
  metadata: metadataSchema,
  contacts: z.array(contactSchema).optional(),
  messages: z.array(inboundMessageSchema).optional(),
  statuses: z.array(statusSchema).optional(),
  errors: z.array(errorSchema).optional(),
});

export type MessagesValue = z.infer<typeof messagesValueSchema>;
export type InboundMessage = z.infer<typeof inboundMessageSchema>;
export type StatusUpdate = z.infer<typeof statusSchema>;

export type InboundDescription =
  | { readonly kind: 'text'; readonly body: string; readonly message: InboundMessage }
  | {
      readonly kind: 'button';
      readonly payload: string;
      readonly text: string;
      readonly message: InboundMessage;
    }
  | { readonly kind: 'other'; readonly type: string; readonly message: InboundMessage };

/** Narrows an inbound message to what the opt-out handler reads. Everything else is `other`. */
export function describeInbound(message: InboundMessage): InboundDescription {
  if (message.type === 'text' && message.text !== undefined) {
    return { kind: 'text', body: message.text.body, message };
  }
  if (message.type === 'button' && message.button !== undefined) {
    return {
      kind: 'button',
      payload: message.button.payload,
      text: message.button.text,
      message,
    };
  }
  return { kind: 'other', type: message.type, message };
}
