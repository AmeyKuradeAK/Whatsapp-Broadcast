import { describe, expect, it } from 'vitest';
import { ENTITY_SCHEMAS, ItemValidationError, parseEntity } from '../src/index.ts';

const TID = 'K7M2Q9XW3ABC';
const NOW_ISO = '2026-12-24T03:30:00.000Z';

const contact = () => ({
  pk: `T#${TID}`,
  sk: 'C#c_ABCDEFGHJKMNPQRSTVWXYZ',
  v: 1,
  t: 'contact',
  phoneE164: '+919876543210',
  tags: ['vip'],
  optIn: { status: 'opted_in', source: 'csv', at: NOW_ISO, categories: ['marketing'] },
  optOut: null,
  createdAt: NOW_ISO,
  extraUnknownField: 'dropped',
});

describe('entity schemas', () => {
  it('has one schema for every in-scope item type and no out-of-scope type', () => {
    expect(Object.keys(ENTITY_SCHEMAS).sort()).toEqual(
      [
        'account',
        'active',
        'audit',
        'bsuid_alias',
        'budget_hour',
        'budget_unique',
        'campaign',
        'contact',
        'dedupe',
        'lease',
        'member',
        'membership',
        'notification',
        'recipient',
        'retry',
        'route',
        'session',
        'suppression',
        'template',
        'tenant',
        'tenant_listing',
        'unrouted',
        'user',
      ].sort(),
    );
    for (const dropped of ['invite', 'flow', 'onboarding', 'inbound_message', 'history_chunk']) {
      expect(Object.keys(ENTITY_SCHEMAS)).not.toContain(dropped);
    }
  });

  it('accepts a valid contact and removes fields the schema does not declare', () => {
    const parsed = parseEntity(contact());
    expect(parsed).not.toHaveProperty('extraUnknownField');
    expect(parsed).toMatchObject({ t: 'contact', v: 1, phoneE164: '+919876543210' });
  });

  it('rejects an item with no type, an unknown type, or a wrong schema version', () => {
    expect(() => parseEntity({ pk: 'T#x', sk: 'y' })).toThrow(ItemValidationError);
    expect(() => parseEntity({ pk: 'T#x', sk: 'y', t: 'invite', v: 1 })).toThrow(
      ItemValidationError,
    );
    expect(() => parseEntity({ ...contact(), v: 2 })).toThrow(ItemValidationError);
  });

  it('names the invalid field path and never the value', () => {
    const bad = { ...contact(), phoneE164: 'not-a-number-secret-value' };
    try {
      parseEntity(bad);
      throw new Error('expected a validation error');
    } catch (error) {
      expect(error).toBeInstanceOf(ItemValidationError);
      const names = (error as ItemValidationError).names;
      expect(names).toEqual(['phoneE164']);
      expect((error as Error).message).not.toContain('secret-value');
    }
  });

  it('caps a contact to ten tags and a recipient to three errors (plan 4.6)', () => {
    expect(() =>
      parseEntity({ ...contact(), tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }),
    ).toThrow(ItemValidationError);
    const recipient = {
      pk: `T#${TID}#CMP#C1`,
      sk: 'R#00000001',
      v: 1,
      t: 'recipient',
      contactKey: 'c_ABCDEFGHJKMNPQRSTVWXYZ',
      state: 'queued',
      attempts: 0,
      errors: [
        { code: 1, title: 'a' },
        { code: 2, title: 'b' },
        { code: 3, title: 'c' },
        { code: 4, title: 'd' },
      ],
    };
    expect(() => parseEntity(recipient)).toThrow(ItemValidationError);
  });

  it('a template name must match the Meta rule', () => {
    const template = {
      pk: `T#${TID}`,
      sk: 'TPL#A1#Bad-Name#en_US',
      v: 1,
      t: 'template',
      accId: 'A1',
      name: 'Bad-Name',
      language: 'en_US',
      status: 'APPROVED',
      category: 'UTILITY',
      parameterFormat: 'NAMED',
      components: [],
      metaId: null,
      lastSyncAt: NOW_ISO,
    };
    expect(() => parseEntity(template)).toThrow(ItemValidationError);
    expect(
      parseEntity({ ...template, sk: 'TPL#A1#order_update#en_US', name: 'order_update' }),
    ).toBeDefined();
  });
});
