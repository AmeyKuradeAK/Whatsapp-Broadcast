import { describe, expect, it } from 'vitest';
import {
  canTransition,
  isKnownRecipientState,
  MESSAGE_STATUSES,
  type MessageStatus,
  nextMessageStatus,
  RECIPIENT_STATES,
} from './states.ts';

const RANK: Record<string, number> = { accepted: 0, sent: 1, delivered: 2, read: 3 };

function rankOf(status: string): number {
  return RANK[status] ?? -1;
}

/** Every ordered sequence of distinct items, including the empty one (326 for 5 items). */
function sequences<T>(items: readonly T[]): T[][] {
  const out: T[][] = [[]];
  const extend = (prefix: T[], remaining: T[]) => {
    remaining.forEach((item, index) => {
      const sequence = [...prefix, item];
      out.push(sequence);
      extend(
        sequence,
        remaining.filter((_, other) => other !== index),
      );
    });
  };
  extend([], [...items]);
  return out;
}

describe('nextMessageStatus', () => {
  it.each([
    [null, 'accepted', 'accepted'],
    [null, 'delivered', 'delivered'],
    ['accepted', 'sent', 'sent'],
    ['sent', 'delivered', 'delivered'],
    ['delivered', 'read', 'read'],
    ['sent', 'read', 'read'], // read without delivered is valid
    ['accepted', 'failed', 'failed'],
    ['sent', 'failed', 'failed'],
    [null, 'failed', 'failed'],
    ['delivered', 'sent', null], // late "sent" never overwrites "delivered"
    ['read', 'delivered', null],
    ['delivered', 'accepted', null],
    ['delivered', 'failed', null], // failed never overwrites delivered
    ['read', 'failed', null], // nor read
    ['failed', 'delivered', null], // failed is terminal
    ['failed', 'failed', null],
    ['sent', 'sent', null], // duplicate
    ['sent', 'deleted', null], // unknown status
    ['sent', '', null],
  ] as const)('from %s with incoming %s gives %s', (current, incoming, expected) => {
    expect(nextMessageStatus(current, incoming)).toBe(expected);
  });

  it('applies every ordering of every subset of statuses without breaking the rules', () => {
    const known: readonly MessageStatus[] = MESSAGE_STATUSES;
    const starts: (MessageStatus | null)[] = [null, ...known];
    let runs = 0;
    for (const start of starts) {
      for (const sequence of sequences(known)) {
        let stored: MessageStatus | null = start;
        for (const incoming of sequence) {
          const before: MessageStatus | null = stored;
          const next: MessageStatus | null = nextMessageStatus(before, incoming);
          runs += 1;
          if (next !== null) {
            stored = next;
          }
          if (before === 'failed') {
            expect(next).toBeNull();
          }
          if (before === 'delivered' || before === 'read') {
            if (incoming === 'failed') {
              expect(next).toBeNull();
            }
          }
          if (next !== null && before !== null && next !== 'failed') {
            expect(rankOf(next)).toBeGreaterThan(rankOf(before));
          }
        }
      }
    }
    expect(runs).toBeGreaterThan(1900);
  });

  it('ends at the highest delivery state when no failure is applied', () => {
    const progress: readonly MessageStatus[] = ['accepted', 'sent', 'delivered', 'read'];
    for (const sequence of sequences(progress)) {
      if (sequence.length === 0) {
        continue;
      }
      let stored: MessageStatus | null = null;
      for (const incoming of sequence) {
        stored = nextMessageStatus(stored, incoming) ?? stored;
      }
      const highest = sequence.reduce((best, status) =>
        rankOf(status) > rankOf(best) ? status : best,
      );
      expect(stored).toBe(highest);
    }
  });
});

describe('canTransition', () => {
  it.each([
    ['queued', 'sending'],
    ['queued', 'skipped'],
    ['queued', 'cancelled'],
    ['deferred', 'queued'],
    ['sending', 'accepted'],
    ['sending', 'delivered'],
    ['sending', 'unknown'],
    ['sending', 'queued'],
    ['accepted', 'sent'],
    ['sent', 'delivered'],
    ['delivered', 'read'],
    ['unknown', 'queued'],
    ['unknown', 'delivered'],
  ])('allows %s to %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  it.each([
    ['read', 'delivered'],
    ['read', 'failed'],
    ['delivered', 'failed'],
    ['failed', 'queued'],
    ['skipped', 'queued'],
    ['cancelled', 'queued'],
    ['queued', 'delivered'],
    ['queued', 'queued'],
    ['nonsense', 'queued'],
    ['queued', 'nonsense'],
    ['constructor', 'queued'],
  ])('forbids %s to %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  it('knows every recipient state and never allows a self transition', () => {
    for (const state of RECIPIENT_STATES) {
      expect(isKnownRecipientState(state)).toBe(true);
      expect(canTransition(state, state)).toBe(false);
    }
  });
});
