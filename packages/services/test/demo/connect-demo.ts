// Connects one number by pasting a WhatsApp Business account ID and token against the fake Meta
// server, then shows what was stored. Run with `pnpm --filter @wbsaas/testing demo:connect`.

import { maskPhone } from '@wbsaas/core';
import { MAIN_TABLE } from '@wbsaas/db';
import { connectFake, createHarness, makeTenant } from '../helpers.ts';

const TOKEN = 'EAAG-demo-token-do-not-use-anywhere';
const h = await createHarness();
try {
  const owner = await makeTenant(h, 'Demo Kitchen');
  const connected = await connectFake(h, owner.owner, TOKEN);
  console.log(
    `Connected: account ${connected.accountId}, number ${maskPhone(connected.displayNumber)}.`,
  );
  console.log(
    `Quality ${connected.qualityRating}, limit ${connected.messagingLimit}, app subscribed: ${connected.webhookSubscribed}.`,
  );

  const stored = JSON.stringify(h.ddb.inspect.snapshot(MAIN_TABLE.name));
  console.log(
    `Token in plain text anywhere in storage: ${stored.includes(TOKEN) ? 'YES (bug)' : 'no'}.`,
  );
  console.log(`Token stored as vault ciphertext: ${stored.includes('"tokenRef"') ? 'yes' : 'no'}.`);
} finally {
  await h.close();
}
