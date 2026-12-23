// Imports a consent CSV with two bad rows for tenant A and prints the accepted count and each
// rejection with its reason. Run with `pnpm --filter @wbsaas/testing demo:contacts`.
import { importContacts, listContacts } from '../../src/index.ts';
import { createHarness, makeTenant } from '../helpers.ts';

const CSV = [
  'phone,name,opt_in_source,opt_in_consent_text,opt_in_timestamp,categories,evidence_ref',
  '+919876543210,Asha,web form,I agree to offers,2026-12-20T10:00:00Z,marketing,form-1',
  '+919876543211,Ravi,web form,,2026-12-20T10:00:00Z,marketing,form-2',
  'not-a-phone,Meera,web form,I agree,2026-12-20T10:00:00Z,utility,form-3',
  '+919876543213,Kiran,web form,I agree,2026-12-20T10:00:00Z,utility,form-4',
].join('\n');

const h = await createHarness();
try {
  const a = await makeTenant(h, 'Tenant A');
  const result = await importContacts(h.deps, a.owner, CSV, { attested: true });
  console.log(`Accepted ${result.accepted} row(s).`);
  for (const rejection of result.rejected) {
    console.log(
      `Rejected row ${rejection.row}: ${rejection.reason}${rejection.column ? ` (column ${rejection.column})` : ''}.`,
    );
  }
  const stored = await listContacts(h.deps, a.owner);
  console.log(
    `Contacts stored for tenant A: ${stored.items.length}. File SHA-256 ${result.fileSha256.slice(0, 12)}...`,
  );
} finally {
  await h.close();
}
