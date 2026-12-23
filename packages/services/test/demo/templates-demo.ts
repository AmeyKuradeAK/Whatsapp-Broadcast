// Two tenants sync the same template name from the same fake Meta list. Each one sees only its own
// account's rows. Run with `pnpm --filter @wbsaas/testing demo:templates`.

import { createMetaClient, createTemplate as createRemoteTemplate } from '@wbsaas/meta';
import {
  connectAccount,
  createAccountMeta,
  listTemplates,
  syncTemplates,
} from '../../src/index.ts';
import { createHarness, makeTenant } from '../helpers.ts';

const h = await createHarness();
try {
  const a = await makeTenant(h, 'Tenant A');
  const b = await makeTenant(h, 'Tenant B');
  const accountA = await connectAccount(
    h.deps,
    a.owner,
    { wabaId: h.fake.config.wabaId, accessToken: 'EAAG-demo-token-a' },
    h.graph,
  );

  h.fake.queueResponse('phone_numbers', {
    status: 200,
    json: {
      data: [
        {
          id: '999988887777',
          display_phone_number: '+91 90000 00001',
          verified_name: 'Tenant B',
          quality_rating: 'GREEN',
          whatsapp_business_manager_messaging_limit: 'TIER_250',
        },
      ],
    },
  });
  const accountB = await connectAccount(
    h.deps,
    b.owner,
    { wabaId: '555544443333', accessToken: 'EAAG-demo-token-b' },
    h.graph,
  );

  const seeder = createMetaClient({
    baseUrl: h.fake.baseUrl,
    graphVersion: 'v27.0',
    tokenProvider: () => 'seed',
  });
  await createRemoteTemplate(
    seeder,
    { phoneNumberId: h.fake.config.phoneNumberId, wabaId: h.fake.config.wabaId },
    {
      name: 'order_update',
      language: 'en_US',
      category: 'UTILITY',
    },
  );

  const resolve = createAccountMeta(h.deps, h.graph);
  const resultA = await syncTemplates(h.deps, a.owner, accountA.accountId, resolve);
  const resultB = await syncTemplates(h.deps, b.owner, accountB.accountId, resolve);
  console.log(`Tenant A synced ${resultA.synced} template(s), tenant B synced ${resultB.synced}.`);

  const seenByA = await listTemplates(h.deps, a.owner, accountA.accountId);
  const seenByB = await listTemplates(h.deps, b.owner, accountB.accountId);
  console.log(
    `Tenant A sees: ${seenByA.map((t) => `${t.name} (${t.language}, ${t.status})`).join(', ')}.`,
  );
  console.log(
    `Tenant B sees: ${seenByB.map((t) => `${t.name} (${t.language}, ${t.status})`).join(', ')}.`,
  );
} finally {
  await h.close();
}
