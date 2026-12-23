// Sends templates through the Meta client to the fake Graph API, prints the parsed responses
// (including the held_for_quality_assessment case), and validates the doc-derived webhook fixtures.
// Run with `pnpm --filter @wbsaas/testing demo:meta`. Stops its own server when done.
import { readdirSync, readFileSync } from 'node:fs';
import { createFakeMeta } from '@wbsaas/fake-meta';
import { createMetaClient, parseWebhook, sendTemplate } from '@wbsaas/meta';

const fake = await createFakeMeta({ clock: () => Date.parse('2026-12-24T09:00:00Z') });
try {
  const client = createMetaClient({
    baseUrl: fake.baseUrl,
    graphVersion: 'v27.0',
    tokenProvider: () => 'demo-token-not-a-secret',
  });
  const ref = { phoneNumberId: fake.config.phoneNumberId, wabaId: fake.config.wabaId };
  const recipient = { phone: '15551230000' };

  const sent = await sendTemplate(client, ref, {
    recipient,
    templateName: 'welcome_offer',
    language: 'en_US',
    components: [{ type: 'body', parameters: [{ type: 'text', text: 'Asha' }] }],
    bizOpaqueCallbackData: 'camp1.rec1',
  });
  console.log(
    `send template welcome_offer: wamid ${sent.wamid}, message_status ${sent.messageStatus}, held ${sent.held}`,
  );

  fake.holdTemplate('promo_paced');
  const held = await sendTemplate(client, ref, {
    recipient,
    templateName: 'promo_paced',
    language: 'en_US',
  });
  console.log(
    `send paced template promo_paced: message_status ${held.messageStatus}, held ${held.held}; keep it accepted and never resend`,
  );

  const fixturesDir = new URL('../fixtures/meta/', import.meta.url);
  for (const name of readdirSync(fixturesDir).sort()) {
    const parsed = parseWebhook(JSON.parse(readFileSync(new URL(name, fixturesDir), 'utf8')));
    const summary = parsed.ok
      ? parsed.changes.map((change) => change.kind).join(', ')
      : `invalid: ${parsed.issues.join('; ')}`;
    console.log(`fixture ${name}: ${summary}`);
  }
} finally {
  await fake.close();
}
