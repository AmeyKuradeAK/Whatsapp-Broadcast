// Builders for `messages` webhook bodies, shaped like the Meta reference (checked 2026-12-24).
// A status webhook for a message sent to a phone number carries `recipient_id`; one sent to a
// BSUID carries `recipient_user_id`. Failed status webhooks omit the `contacts` array (Meta doc).
// Inbound text from a username-only user has no `from` and no `wa_id`, only `from_user_id`.

export interface FakeIdentity {
  readonly phoneNumberId: string;
  readonly wabaId: string;
  readonly displayPhoneNumber: string;
}

export interface StatusInput {
  readonly messageId: string;
  readonly status: 'sent' | 'delivered' | 'read' | 'failed';
  /** Recipient phone number without `+`, when the message was sent to a phone number. */
  readonly recipientId?: string;
  /** Recipient BSUID, when the message was sent to a BSUID. */
  readonly recipientUserId?: string;
  readonly error?: { readonly code: number; readonly title: string; readonly details: string };
}

export interface InboundTextInput {
  readonly messageId: string;
  readonly body: string;
  /** Sender phone number without `+`. Omit for a BSUID-only sender. */
  readonly from?: string;
  /** Sender BSUID. Required when `from` is omitted. */
  readonly fromUserId?: string;
  readonly profileName?: string;
}

export interface WebhookEnvelope {
  readonly object: 'whatsapp_business_account';
  readonly entry: ReadonlyArray<{
    readonly id: string;
    readonly time: number;
    readonly changes: ReadonlyArray<{
      readonly field: 'messages';
      readonly value: Record<string, unknown>;
    }>;
  }>;
}

function envelope(
  identity: FakeIdentity,
  timestampSeconds: number,
  value: Record<string, unknown>,
): WebhookEnvelope {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: identity.wabaId,
        time: timestampSeconds,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: identity.displayPhoneNumber,
                phone_number_id: identity.phoneNumberId,
              },
              ...value,
            },
          },
        ],
      },
    ],
  };
}

export function statusEnvelope(
  identity: FakeIdentity,
  input: StatusInput,
  timestampSeconds: number,
): WebhookEnvelope {
  const status: Record<string, unknown> = {
    id: input.messageId,
    status: input.status,
    timestamp: String(timestampSeconds),
  };
  if (input.recipientId !== undefined) {
    status['recipient_id'] = input.recipientId;
  }
  if (input.recipientUserId !== undefined) {
    status['recipient_user_id'] = input.recipientUserId;
  }
  if (input.status === 'failed' && input.error) {
    status['errors'] = [
      {
        code: input.error.code,
        title: input.error.title,
        message: input.error.title,
        error_data: { details: input.error.details },
      },
    ];
  }
  return envelope(identity, timestampSeconds, { statuses: [status] });
}

export function inboundTextEnvelope(
  identity: FakeIdentity,
  input: InboundTextInput,
  timestampSeconds: number,
): WebhookEnvelope {
  if (input.from === undefined && input.fromUserId === undefined) {
    throw new Error('An inbound message needs a from phone number or a from_user_id BSUID');
  }
  const contact: Record<string, unknown> = {};
  const message: Record<string, unknown> = {
    id: input.messageId,
    timestamp: String(timestampSeconds),
    type: 'text',
    text: { body: input.body },
  };
  if (input.from !== undefined) {
    contact['wa_id'] = input.from;
    message['from'] = input.from;
  }
  if (input.fromUserId !== undefined) {
    contact['user_id'] = input.fromUserId;
    message['from_user_id'] = input.fromUserId;
  }
  if (input.profileName !== undefined) {
    contact['profile'] = { name: input.profileName };
  }
  return envelope(identity, timestampSeconds, {
    contacts: [contact],
    messages: [message],
  });
}
