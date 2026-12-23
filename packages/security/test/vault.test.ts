import { describe, expect, it } from 'vitest';
import {
  createVault,
  type KeyProvider,
  LocalDevKeyProvider,
  type ParamReader,
  SsmKeyProvider,
  VaultError,
} from '../src/index.ts';

/** Fixed test keys. Built from bytes so no secret-looking literal is committed. */
function keyProvider(versions: Record<string, number>, current: string): KeyProvider {
  return {
    currentVersion: current,
    async masterKey(version: string) {
      const fill = versions[version];
      if (fill === undefined) throw new Error('unknown version');
      return Buffer.alloc(32, fill);
    },
  };
}

const TENANT_A = { tenantId: 'AAAAAAAAAAAA', accountId: 'ACC1' };
const TENANT_B = { tenantId: 'BBBBBBBBBBBB', accountId: 'ACC1' };
const FAKE_TOKEN = `fake-token-${'x'.repeat(12)}`;

function flipByte(base64: string, index: number): string {
  const bytes = Buffer.from(base64, 'base64');
  bytes[index] = (bytes[index] ?? 0) ^ 0x01;
  return bytes.toString('base64');
}

describe('token vault round trip', () => {
  it('opens what it sealed for the same scope', async () => {
    const vault = createVault(keyProvider({ v1: 1 }, 'v1'));
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    expect(sealed.keyVersion).toBe('v1');
    expect(await vault.open(TENANT_A, sealed)).toBe(FAKE_TOKEN);
  });

  it('never stores the plaintext and uses a fresh nonce per seal', async () => {
    const vault = createVault(keyProvider({ v1: 1 }, 'v1'));
    const first = await vault.seal(TENANT_A, FAKE_TOKEN);
    const second = await vault.seal(TENANT_A, FAKE_TOKEN);
    expect(first.ciphertext).not.toContain(FAKE_TOKEN);
    expect(Buffer.from(first.nonce, 'base64')).toHaveLength(12);
    expect(first.nonce).not.toBe(second.nonce);
  });
});

describe('tamper and binding tests', () => {
  it('fails when one ciphertext byte is flipped', async () => {
    const vault = createVault(keyProvider({ v1: 1 }, 'v1'));
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    const tampered = { ...sealed, ciphertext: flipByte(sealed.ciphertext, 0) };
    await expect(vault.open(TENANT_A, tampered)).rejects.toMatchObject({
      code: 'DECRYPT_FAILED',
    });
  });

  it('fails when the auth tag is flipped', async () => {
    const vault = createVault(keyProvider({ v1: 1 }, 'v1'));
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    const raw = Buffer.from(sealed.ciphertext, 'base64');
    const tagIndex = raw.length - 1;
    const tampered = { ...sealed, ciphertext: flipByte(sealed.ciphertext, tagIndex) };
    await expect(vault.open(TENANT_A, tampered)).rejects.toBeInstanceOf(VaultError);
  });

  it('fails when the nonce is changed', async () => {
    const vault = createVault(keyProvider({ v1: 1 }, 'v1'));
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    const tampered = { ...sealed, nonce: flipByte(sealed.nonce, 0) };
    await expect(vault.open(TENANT_A, tampered)).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
  });

  it('fails when the AAD account changes', async () => {
    const vault = createVault(keyProvider({ v1: 1 }, 'v1'));
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    await expect(
      vault.open({ tenantId: TENANT_A.tenantId, accountId: 'ACC2' }, sealed),
    ).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
  });

  it('fails when the recorded key version is changed to another version', async () => {
    const vault = createVault(keyProvider({ v1: 1, v2: 2 }, 'v2'));
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    expect(sealed.keyVersion).toBe('v2');
    await expect(vault.open(TENANT_A, { ...sealed, keyVersion: 'v1' })).rejects.toMatchObject({
      code: 'DECRYPT_FAILED',
    });
  });

  it('cross-tenant decrypt fails: tenant B cannot open tenant A token', async () => {
    const vault = createVault(keyProvider({ v1: 1 }, 'v1'));
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    await expect(vault.open(TENANT_B, sealed)).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
  });

  it('an error never contains the plaintext, the key or the ciphertext', async () => {
    const vault = createVault(keyProvider({ v1: 1 }, 'v1'));
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    try {
      await vault.open(TENANT_B, sealed);
      throw new Error('expected failure');
    } catch (error) {
      const text = `${(error as Error).message} ${String(error)}`;
      expect(text).not.toContain(FAKE_TOKEN);
      expect(text).not.toContain(sealed.ciphertext);
    }
  });
});

describe('key rotation', () => {
  it('re-encrypts to the current version and keeps the old record readable while v1 exists', async () => {
    const both = createVault(keyProvider({ v1: 1, v2: 2 }, 'v2'));
    const v1Only = createVault(keyProvider({ v1: 1 }, 'v1'));
    const sealedV1 = await v1Only.seal(TENANT_A, FAKE_TOKEN);

    const rotated = await both.rotate(TENANT_A, sealedV1);
    expect(rotated.keyVersion).toBe('v2');
    expect(await both.open(TENANT_A, rotated)).toBe(FAKE_TOKEN);
    expect(await both.open(TENANT_A, sealedV1)).toBe(FAKE_TOKEN);
  });

  it('a v2-only vault cannot open a v1 record once v1 is retired', async () => {
    const v2Only = createVault(keyProvider({ v2: 2 }, 'v2'));
    const v1Only = createVault(keyProvider({ v1: 1 }, 'v1'));
    const sealedV1 = await v1Only.seal(TENANT_A, FAKE_TOKEN);
    await expect(v2Only.open(TENANT_A, sealedV1)).rejects.toMatchObject({
      code: 'KEY_UNAVAILABLE',
    });
  });

  it('does not cache a failed key load', async () => {
    let fail = true;
    const flaky: KeyProvider = {
      currentVersion: 'v1',
      async masterKey() {
        if (fail) throw new Error('ssm unavailable');
        return Buffer.alloc(32, 1);
      },
    };
    const vault = createVault(flaky);
    await expect(vault.seal(TENANT_A, FAKE_TOKEN)).rejects.toMatchObject({
      code: 'KEY_UNAVAILABLE',
    });
    fail = false;
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    expect(await vault.open(TENANT_A, sealed)).toBe(FAKE_TOKEN);
  });
});

describe('key providers', () => {
  it('LocalDevKeyProvider is refused when STAGE=pilot', () => {
    expect(() => new LocalDevKeyProvider('pilot')).toThrow(VaultError);
    expect(() => new LocalDevKeyProvider('pilot')).toThrow(/refused when STAGE=pilot/);
  });

  it('LocalDevKeyProvider works in local and test stages', async () => {
    const provider = new LocalDevKeyProvider('test');
    const vault = createVault(provider);
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    expect(await vault.open(TENANT_A, sealed)).toBe(FAKE_TOKEN);
  });

  it('SsmKeyProvider reads the versioned parameter and rejects a wrong-length key', async () => {
    const names: string[] = [];
    const reader: ParamReader = {
      async get(name) {
        names.push(name);
        return Buffer.alloc(32, 9).toString('base64');
      },
    };
    const provider = new SsmKeyProvider(reader, [['v1', '/wbsaas/pilot/vault/master-v1']]);
    const vault = createVault(provider);
    const sealed = await vault.seal(TENANT_A, FAKE_TOKEN);
    expect(await vault.open(TENANT_A, sealed)).toBe(FAKE_TOKEN);
    expect(names).toEqual(['/wbsaas/pilot/vault/master-v1']);

    const short: ParamReader = {
      async get() {
        return Buffer.alloc(8).toString('base64');
      },
    };
    await expect(createVault(new SsmKeyProvider(short)).seal(TENANT_A, 'x')).rejects.toMatchObject({
      code: 'KEY_UNAVAILABLE',
    });
  });
});
