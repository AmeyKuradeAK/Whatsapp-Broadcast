// Two tenants try to connect the same WhatsApp number. The second one is refused and nothing is
// written for it. Run with `pnpm --filter @wbsaas/testing demo:tenancy` (script in packages/testing).
import { MAIN_TABLE } from '@wbsaas/db';
import { connectFake, createHarness, makeTenant } from '../helpers.ts';

const h = await createHarness();
try {
  const a = await makeTenant(h, 'Tenant A');
  const b = await makeTenant(h, 'Tenant B');

  const first = await connectFake(h, a.owner, 'EAAG-demo-token-tenant-a');
  console.log(`Tenant A connected number ${first.phoneNumberId} as account ${first.accountId}.`);

  try {
    await connectFake(h, b.owner, 'EAAG-demo-token-tenant-b');
    console.log('Tenant B connected too. This is a bug: a number must belong to one tenant.');
  } catch (error) {
    const code = (error as { code?: string }).code ?? 'UNKNOWN';
    console.log(`Tenant B refused: ${code}. No account or route was written for tenant B.`);
  }
  const accountsOfB = h.ddb.inspect
    .snapshot(MAIN_TABLE.name)
    .filter((item) => String(item['pk']).startsWith(`T#${b.tid}`) && item['t'] === 'account');
  console.log(`Account items for tenant B: ${accountsOfB.length}.`);
} finally {
  await h.close();
}
