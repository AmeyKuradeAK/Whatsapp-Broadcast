// Webhook schemas, signature check and path builder. Fixtures are doc-derived JSON kept in
// packages/testing/fixtures/meta and read here as data (a file read, not a package import, so the
// dependency rule and the Turbo graph are unchanged).
import { readFileSync } from 'node:fs';
import { signPayload } from '@wbsaas/fake-meta';
import { describe, expect, it } from 'vitest';
import {
  accountPaths,
  describeInbound,
  parseWebhook,
  phoneIdFor,
  verifyMetaSignature,
} from '../src/index.ts';

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../../testing/fixtures/meta/${name}`, import.meta.url), 'utf8'),
  );
}

function firstChange(name: string) {
  const parsed = parseWebhook(fixture(name));
  if (!parsed.ok) {
    throw new Error(`fixture ${name} did not parse: ${parsed.issues.join('; ')}`);
  }
  const [change] = parsed.changes;
  if (change === undefined) {
    throw new Error(`fixture ${name} has no change`);
  }
  return change;
}

describe('messages webhook schema', () => {
  it('parses an inbound text with phone and BSUID identity', () => {
    const change = firstChange('messages-inbound-text.json');
    expect(change.kind).toBe('messages');
    if (change.kind !== 'messages') return;
    const [message] = change.value.messages ?? [];
    expect(message).toBeDefined();
    expect(describeInbound(message as NonNullable<typeof message>)).toMatchObject({
      kind: 'text',
      body: 'STOP',
    });
    expect(change.value.contacts?.[0]).toMatchObject({
      wa_id: '16505551234',
      user_id: 'US.13491208655302741918',
    });
  });

  it('parses a BSUID-only inbound text with no from and no wa_id', () => {
    const change = firstChange('messages-inbound-bsuid-only.json');
    if (change.kind !== 'messages') throw new Error('expected messages');
    const [message] = change.value.messages ?? [];
    expect(message?.from).toBeUndefined();
    expect(message?.from_user_id).toBe('US.13491208655302741918');
    expect(change.value.contacts?.[0]?.wa_id).toBeUndefined();
    expect(describeInbound(message as NonNullable<typeof message>).kind).toBe('text');
  });

  it('parses any other message type as opaque, with only its base fields', () => {
    const change = firstChange('messages-inbound-image.json');
    if (change.kind !== 'messages') throw new Error('expected messages');
    const [message] = change.value.messages ?? [];
    expect(message).toBeDefined();
    expect(describeInbound(message as NonNullable<typeof message>)).toMatchObject({
      kind: 'other',
      type: 'image',
    });
  });

  it('parses a failed status with its error and a delivered status to a BSUID', () => {
    const failed = firstChange('messages-status-failed-131049.json');
    if (failed.kind !== 'messages') throw new Error('expected messages');
    expect(failed.value.statuses?.[0]).toMatchObject({
      status: 'failed',
      recipient_id: '16505551234',
      errors: [{ code: 131049 }],
    });
    const delivered = firstChange('messages-status-delivered-bsuid.json');
    if (delivered.kind !== 'messages') throw new Error('expected messages');
    expect(delivered.value.statuses?.[0]).toMatchObject({
      status: 'delivered',
      recipient_user_id: 'US.13491208655302741918',
    });
    expect(delivered.value.statuses?.[0]?.recipient_id).toBeUndefined();
  });

  it('reports an inbound message with no sender identity as invalid, naming the path only', () => {
    const body = fixture('messages-inbound-text.json') as {
      entry: Array<{ changes: Array<{ value: { messages: Array<Record<string, unknown>> } }> }>;
    };
    const message = body.entry[0]?.changes[0]?.value.messages[0];
    if (message) {
      delete message['from'];
      delete message['from_user_id'];
    }
    const parsed = parseWebhook(body);
    if (!parsed.ok) throw new Error('envelope should parse');
    const change = parsed.changes[0];
    expect(change?.kind).toBe('invalid');
    if (change?.kind !== 'invalid') return;
    expect(change.issues.join(' ')).not.toMatch(/16505551234|US\./);
  });
});

describe('other webhook fields', () => {
  it('parses user_preferences stop with wa_id and BSUID', () => {
    const change = firstChange('user-preferences-stop.json');
    if (change.kind !== 'user_preferences') throw new Error('expected user_preferences');
    expect(change.value.user_preferences[0]).toMatchObject({
      value: 'stop',
      category: 'marketing_messages',
      wa_id: '16505551234',
    });
  });

  it('ignores a field it does not handle without reading its value', () => {
    const body = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '1',
          changes: [{ field: 'account_update', value: { anything: ['goes', 1, null] } }],
        },
      ],
    };
    expect(parseWebhook(body)).toEqual({
      ok: true,
      changes: [{ kind: 'ignored', wabaId: '1', field: 'account_update' }],
    });
  });

  it('refuses a body for another object type or with no entry array', () => {
    expect(parseWebhook({ object: 'page', entry: [] }).ok).toBe(false);
    expect(parseWebhook({ object: 'whatsapp_business_account' }).ok).toBe(false);
  });
});

describe('signature', () => {
  const secret = 'app-secret-for-tests';
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });

  it('accepts the signature of the exact raw bytes', () => {
    expect(verifyMetaSignature(secret, body, signPayload(secret, body))).toBe(true);
  });

  it('rejects a tampered body, a wrong secret, a missing or malformed header', () => {
    const header = signPayload(secret, body);
    expect(verifyMetaSignature(secret, `${body} `, header)).toBe(false);
    expect(verifyMetaSignature('other-secret', body, header)).toBe(false);
    expect(verifyMetaSignature(secret, body, null)).toBe(false);
    expect(verifyMetaSignature(secret, body, undefined)).toBe(false);
    expect(verifyMetaSignature(secret, body, 'sha1=' + 'a'.repeat(40))).toBe(false);
    expect(verifyMetaSignature(secret, body, header.toUpperCase())).toBe(false);
  });
});

describe('path builder', () => {
  const ref = { phoneNumberId: '106540352242922', wabaId: '102290129340398' };

  it('builds the paths for today’s account model (phone number ID plus Messaging account ID)', () => {
    const paths = accountPaths(ref);
    expect({
      phone: paths.phone(),
      messages: paths.messages(),
      phoneNumbers: paths.phoneNumbers(),
      subscribedApps: paths.subscribedApps(),
      templates: paths.templates(),
    }).toEqual({
      phone: '/106540352242922',
      messages: '/106540352242922/messages',
      phoneNumbers: '/102290129340398/phone_numbers',
      subscribedApps: '/102290129340398/subscribed_apps',
      templates: '/102290129340398/message_templates',
    });
  });

  it('switches the phone identifier to the WAAC ID only in waac mode (2028 model)', () => {
    const withWaac = { ...ref, waacId: '555000111222333' };
    expect(phoneIdFor(withWaac)).toBe('106540352242922');
    expect(phoneIdFor(withWaac, 'waac')).toBe('555000111222333');
    expect(accountPaths(withWaac, 'waac').messages()).toBe('/555000111222333/messages');
    expect(accountPaths(withWaac).messages()).toBe('/106540352242922/messages');
  });

  it('refuses waac mode without a WAAC ID', () => {
    expect(() => phoneIdFor(ref, 'waac')).toThrow(/needs a waacId/);
  });
});
