// Shows that tenant B cannot decrypt tenant A's token. Prints outcomes only, never the token.
// Run with `pnpm --filter @wbsaas/security demo:vault`.
import { createVault, LocalDevKeyProvider, VaultError } from '../src/index.ts';

const FAKE_TOKEN = 'fake-token-for-demo-only';
const tenantA = { tenantId: 'AAAAAAAAAAAA', accountId: 'ACC1' };
const tenantB = { tenantId: 'BBBBBBBBBBBB', accountId: 'ACC1' };

const vault = createVault(new LocalDevKeyProvider('local'));
const sealed = await vault.seal(tenantA, FAKE_TOKEN);
console.log(`tenant A sealed a token under key ${sealed.keyVersion}; stored form has no plaintext`);

const opened = await vault.open(tenantA, sealed);
console.log(`tenant A opens its own token: ${opened === FAKE_TOKEN ? 'ok' : 'MISMATCH'}`);

try {
  await vault.open(tenantB, sealed);
  console.log('tenant B opens tenant A token: UNEXPECTED SUCCESS');
} catch (error) {
  const code = error instanceof VaultError ? error.code : 'unknown';
  console.log(`tenant B cannot decrypt tenant A token: refused (${code})`);
}
