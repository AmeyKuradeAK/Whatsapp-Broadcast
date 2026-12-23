// Message status (reported by Meta status webhooks) and campaign recipient state
// machines. Port of app/models/states.py.
//
// Message status is ranked accepted(0) < sent(1) < delivered(2) < read(3). A lower
// rank never overwrites a higher one, and "read" without "delivered" is valid.
// "failed" is terminal: nothing overwrites it, and it never overwrites
// "delivered" or "read".

export const MESSAGE_STATUSES = ['accepted', 'sent', 'delivered', 'read', 'failed'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

const MESSAGE_STATUS_RANK = { accepted: 0, sent: 1, delivered: 2, read: 3 } as const;

export const RECIPIENT_STATES = [
  'queued',
  'sending',
  'accepted',
  'sent',
  'delivered',
  'read',
  'failed',
  'deferred',
  'skipped',
  'unknown',
  'cancelled',
] as const;
export type RecipientState = (typeof RECIPIENT_STATES)[number];

const DELIVERY_PROGRESS: readonly RecipientState[] = [
  'accepted',
  'sent',
  'delivered',
  'read',
  'failed',
];

// A status webhook can arrive before the send call returns, so "sending" may jump
// straight to any delivery state. "queued" and "deferred" cover retries.
// "unknown" means the send outcome is not known. Reconciliation resolves it to a
// delivery state or back to the queue.
const TRANSITIONS: ReadonlyMap<RecipientState, ReadonlySet<RecipientState>> = new Map<
  RecipientState,
  ReadonlySet<RecipientState>
>([
  ['queued', new Set<RecipientState>(['sending', 'deferred', 'skipped', 'cancelled'])],
  ['deferred', new Set<RecipientState>(['queued', 'skipped', 'cancelled'])],
  [
    'sending',
    new Set<RecipientState>(['queued', 'deferred', 'unknown', 'cancelled', ...DELIVERY_PROGRESS]),
  ],
  ['accepted', new Set<RecipientState>(['sent', 'delivered', 'read', 'failed'])],
  ['sent', new Set<RecipientState>(['delivered', 'read', 'failed'])],
  ['delivered', new Set<RecipientState>(['read'])],
  ['read', new Set<RecipientState>()],
  ['failed', new Set<RecipientState>()],
  ['unknown', new Set<RecipientState>(['queued', ...DELIVERY_PROGRESS])],
  ['skipped', new Set<RecipientState>()],
  ['cancelled', new Set<RecipientState>()],
]);

export function isMessageStatus(value: unknown): value is MessageStatus {
  return typeof value === 'string' && (MESSAGE_STATUSES as readonly string[]).includes(value);
}

export function isRecipientState(value: unknown): value is RecipientState {
  return typeof value === 'string' && (RECIPIENT_STATES as readonly string[]).includes(value);
}

/**
 * Decide the stored status after a status webhook. Returns the status to store,
 * or null when the update must be ignored (unknown value, duplicate, out of
 * order, or overwriting a final state).
 */
export function nextMessageStatus(
  current: MessageStatus | null,
  incoming: string,
): MessageStatus | null {
  if (!isMessageStatus(incoming)) {
    return null;
  }
  if (current === null) {
    return incoming;
  }
  if (current === incoming || current === 'failed') {
    return null;
  }
  if (incoming === 'failed') {
    return current === 'delivered' || current === 'read' ? null : 'failed';
  }
  return MESSAGE_STATUS_RANK[incoming] > MESSAGE_STATUS_RANK[current] ? incoming : null;
}

/** True if a campaign recipient may move from `from` to `to`. */
export function canTransition(from: string, to: string): boolean {
  if (!isRecipientState(from) || !isRecipientState(to)) {
    return false;
  }
  return TRANSITIONS.get(from)?.has(to) ?? false;
}

/** True if the state machine has a transition entry for this recipient state. */
export function isKnownRecipientState(state: RecipientState): boolean {
  return TRANSITIONS.has(state);
}
