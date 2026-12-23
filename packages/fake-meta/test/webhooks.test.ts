// biome-ignore-all lint/complexity/useLiteralKeys: the webhook payload is untyped JSON; TypeScript rejects dot access on it.
// Signed webhook delivery, signature round trip and the documented webhook shapes.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createFakeMeta,
  type FakeMeta,
  inboundTextEnvelope,
  signPayload,
  statusEnvelope,
  verifySignature,
} from '../src/index.ts';

interface Received {
  readonly signature: string | undefined;
  readonly raw: string;
}

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) {
    await cleanup.pop()?.();
  }
});

async function sink(): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = [];
  const server: Server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      received.push({
        signature: req.headers['x-hub-signature-256'] as string | undefined,
        raw: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(200);
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { url: `http://127.0.0.1:${port}/webhook`, received };
}

async function fakeWithSink(): Promise<{ fake: FakeMeta; received: Received[] }> {
  const fake = await createFakeMeta({ clock: () => 1_700_000_000_000 });
  cleanup.push(() => fake.close());
  const target = await sink();
  fake.setWebhookTarget(target.url);
  return { fake, received: target.received };
}

describe('signature', () => {
  it('round trips over the raw bytes', () => {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const header = signPayload('secret-x', body);
    expect(header.startsWith('sha256=')).toBe(true);
    expect(verifySignature('secret-x', body, header)).toBe(true);
  });

  it('rejects a tampered body, a wrong secret and a missing header', () => {
    const body = '{"a":1}';
    const header = signPayload('secret-x', body);
    expect(verifySignature('secret-x', '{"a":2}', header)).toBe(false);
    expect(verifySignature('other-secret', body, header)).toBe(false);
    expect(verifySignature('secret-x', body, undefined)).toBe(false);
    expect(verifySignature('secret-x', body, 'sha1=abc')).toBe(false);
  });
});

describe('webhook envelopes', () => {
  it('builds a delivered status for a phone number recipient', async () => {
    const fake = await createFakeMeta({ clock: () => 1_700_000_000_000 });
    cleanup.push(() => fake.close());
    const envelope = fake.statusEvent({
      messageId: 'wamid.X',
      status: 'delivered',
      recipientId: '15551230000',
    });
    const value = envelope.entry[0]?.changes[0]?.value as Record<string, unknown>;
    expect(value['statuses']).toEqual([
      {
        id: 'wamid.X',
        status: 'delivered',
        timestamp: '1700000000',
        recipient_id: '15551230000',
      },
    ]);
    expect(value['contacts']).toBeUndefined();
  });

  it('builds a failed status with an error object and no contacts array', () => {
    const envelope = statusEnvelope(
      { phoneNumberId: 'P', wabaId: 'W', displayPhoneNumber: '1555' },
      {
        messageId: 'wamid.Y',
        status: 'failed',
        recipientUserId: 'US.13491208655302741918',
        error: { code: 131049, title: 'Per-user limit', details: 'Wait 24 hours.' },
      },
      1_700_000_000,
    );
    const value = envelope.entry[0]?.changes[0]?.value as Record<string, unknown>;
    const status = (value['statuses'] as Array<Record<string, unknown>>)[0];
    expect(status?.['recipient_user_id']).toBe('US.13491208655302741918');
    expect(status?.['recipient_id']).toBeUndefined();
    expect(status?.['errors']).toEqual([
      {
        code: 131049,
        title: 'Per-user limit',
        message: 'Per-user limit',
        error_data: { details: 'Wait 24 hours.' },
      },
    ]);
    expect(value['contacts']).toBeUndefined();
  });

  it('builds a BSUID-only inbound text with no from and no wa_id', () => {
    const envelope = inboundTextEnvelope(
      { phoneNumberId: 'P', wabaId: 'W', displayPhoneNumber: '1555' },
      { messageId: 'wamid.Z', body: 'STOP', fromUserId: 'US.13491208655302741918' },
      1_700_000_000,
    );
    const value = envelope.entry[0]?.changes[0]?.value as Record<string, unknown>;
    const contact = (value['contacts'] as Array<Record<string, unknown>>)[0];
    const message = (value['messages'] as Array<Record<string, unknown>>)[0];
    expect(contact).toEqual({ user_id: 'US.13491208655302741918' });
    expect(message?.['from']).toBeUndefined();
    expect(message?.['from_user_id']).toBe('US.13491208655302741918');
    expect(message?.['text']).toEqual({ body: 'STOP' });
  });

  it('refuses an inbound message with no sender identity', () => {
    expect(() =>
      inboundTextEnvelope(
        { phoneNumberId: 'P', wabaId: 'W', displayPhoneNumber: '1555' },
        { messageId: 'wamid.Q', body: 'hi' },
        1,
      ),
    ).toThrow(/needs a from/);
  });
});

describe('signed delivery', () => {
  it('posts a signed envelope that verifies against the raw body', async () => {
    const { fake, received } = await fakeWithSink();
    const envelope = fake.statusEvent({ messageId: 'wamid.A', status: 'sent' });
    const results = await fake.deliver([envelope]);
    expect(results).toEqual([{ status: 200 }]);
    const [delivered] = received;
    expect(delivered).toBeDefined();
    expect(verifySignature(fake.config.appSecret, delivered?.raw ?? '', delivered?.signature)).toBe(
      true,
    );
    expect(verifySignature('wrong-secret', delivered?.raw ?? '', delivered?.signature)).toBe(false);
  });

  it('delivers duplicates when the duplicate switch is on', async () => {
    const { fake, received } = await fakeWithSink();
    fake.setDuplicateDeliveries(2);
    await fake.deliver([fake.statusEvent({ messageId: 'wamid.D', status: 'delivered' })]);
    expect(received).toHaveLength(3);
    expect(new Set(received.map((r) => r.raw)).size).toBe(1);
  });

  it('delivers in reverse order when the reorder switch is on', async () => {
    const { fake, received } = await fakeWithSink();
    fake.setReorderDeliveries(true);
    await fake.deliver([
      fake.statusEvent({ messageId: 'wamid.1', status: 'sent' }),
      fake.statusEvent({ messageId: 'wamid.2', status: 'delivered' }),
    ]);
    const ids = received.map((r) => {
      const parsed = JSON.parse(r.raw) as {
        entry: Array<{ changes: Array<{ value: { statuses: Array<{ id: string }> } }> }>;
      };
      return parsed.entry[0]?.changes[0]?.value.statuses[0]?.id;
    });
    expect(ids).toEqual(['wamid.2', 'wamid.1']);
  });

  it('refuses to deliver without a webhook target', async () => {
    const fake = await createFakeMeta();
    cleanup.push(() => fake.close());
    await expect(
      fake.deliver([fake.statusEvent({ messageId: 'x', status: 'sent' })]),
    ).rejects.toThrow(/No webhook target/);
  });
});
