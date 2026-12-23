// Sends a template to the fake Meta API, then posts a signed `delivered` webhook to a local sink
// and prints the signature check. Starts and stops its own servers; nothing is left running.
// Run with `pnpm --filter @wbsaas/fake-meta demo`.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createFakeMeta, verifySignature } from '../src/index.ts';

const fake = await createFakeMeta({ clock: () => Date.parse('2026-12-24T09:00:00Z') });

const received: Array<{ signature: string | undefined; raw: string }> = [];
const sink = createServer((req: IncomingMessage, res) => {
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

try {
  await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', () => resolve()));
  const sinkPort = (sink.address() as AddressInfo).port;
  fake.setWebhookTarget(`http://127.0.0.1:${sinkPort}/webhook`);

  const send = await fetch(`${fake.baseUrl}/v27.0/${fake.config.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: '15551230000',
      type: 'template',
      template: { name: 'welcome_offer', language: { code: 'en_US' } },
    }),
  });
  const sendBody = (await send.json()) as { messages: Array<{ id: string }> };
  console.log(`send template: HTTP ${send.status}, message id ${sendBody.messages[0]?.id}`);

  const deliveries = await fake.deliver([
    fake.statusEvent({
      messageId: sendBody.messages[0]?.id ?? 'wamid.none',
      status: 'delivered',
      recipientId: '15551230000',
    }),
  ]);
  console.log(`signed delivered webhook: sink answered HTTP ${deliveries[0]?.status}`);

  const delivered = received[0];
  const verified = verifySignature(
    fake.config.appSecret,
    delivered?.raw ?? '',
    delivered?.signature,
  );
  console.log(`signature verified against the raw body: ${verified ? 'yes' : 'NO'}`);
} finally {
  await fake.close();
  await new Promise<void>((resolve) => sink.close(() => resolve()));
}
