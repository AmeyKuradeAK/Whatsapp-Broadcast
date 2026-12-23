// Token vault: AES-256-GCM with a per-tenant key derived by HKDF-SHA256 from a master key.
//
//   tenant key = HKDF-SHA256(master, salt = tenantId, info = "wa-token-v1", 32 bytes)
//   AAD        = "tenantId|accountId|keyVersion"
//
// A ciphertext copied to another tenant, another account or another key version fails the GCM
// tag check. Errors never include the plaintext, the key or the ciphertext.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { ParamReader, Stage } from './config.ts';
import { SSM_PARAMETERS } from './config.ts';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HKDF_INFO = 'wa-token-v1';

export class VaultError extends Error {
  readonly code: 'DECRYPT_FAILED' | 'KEY_UNAVAILABLE' | 'KEY_REFUSED';

  constructor(code: VaultError['code'], message: string) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}

/** Source of master keys. Each version is 32 bytes and never leaves this process. */
export interface KeyProvider {
  readonly currentVersion: string;
  masterKey(version: string): Promise<Buffer>;
}

/** The stored form of one encrypted token. Safe to store, never safe to return to a client. */
export interface SealedToken {
  ciphertext: string;
  nonce: string;
  keyVersion: string;
}

export interface TokenScope {
  tenantId: string;
  accountId: string;
}

export interface Vault {
  seal(scope: TokenScope, plaintext: string): Promise<SealedToken>;
  open(scope: TokenScope, sealed: SealedToken): Promise<string>;
  /** Re-encrypt one token under the current key version. The input record is not modified. */
  rotate(scope: TokenScope, sealed: SealedToken): Promise<SealedToken>;
}

function aadFor(scope: TokenScope, keyVersion: string): Buffer {
  return Buffer.from(`${scope.tenantId}|${scope.accountId}|${keyVersion}`, 'utf8');
}

function decodeMaster(bytes: Buffer): Buffer {
  if (bytes.length !== KEY_BYTES) {
    throw new VaultError('KEY_UNAVAILABLE', 'Master key has the wrong length');
  }
  return bytes;
}

function deriveTenantKey(master: Buffer, tenantId: string): Buffer {
  return Buffer.from(hkdfSync('sha256', master, tenantId, HKDF_INFO, KEY_BYTES));
}

export function createVault(keys: KeyProvider): Vault {
  // Derived keys are cached per (version, tenant). A failed load is not cached.
  const derived = new Map<string, Promise<Buffer>>();

  function tenantKeyFor(scope: TokenScope, version: string): Promise<Buffer> {
    const id = `${version}\u0000${scope.tenantId}`;
    const cached = derived.get(id);
    if (cached) return cached;
    const loaded = keys
      .masterKey(version)
      .then((master) => deriveTenantKey(decodeMaster(master), scope.tenantId))
      .catch((error: unknown) => {
        if (error instanceof VaultError) throw error;
        throw new VaultError('KEY_UNAVAILABLE', 'Master key could not be loaded');
      });
    derived.set(id, loaded);
    loaded.catch(() => derived.delete(id));
    return loaded;
  }

  const vault: Vault = {
    async seal(scope, plaintext) {
      const version = keys.currentVersion;
      const key = await tenantKeyFor(scope, version);
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(aadFor(scope, version));
      const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return {
        ciphertext: Buffer.concat([body, cipher.getAuthTag()]).toString('base64'),
        nonce: nonce.toString('base64'),
        keyVersion: version,
      };
    },
    async open(scope, sealed) {
      const key = await tenantKeyFor(scope, sealed.keyVersion);
      try {
        const raw = Buffer.from(sealed.ciphertext, 'base64');
        if (raw.length < TAG_BYTES) throw new Error('ciphertext too short');
        const body = raw.subarray(0, raw.length - TAG_BYTES);
        const tag = raw.subarray(raw.length - TAG_BYTES);
        const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(sealed.nonce, 'base64'), {
          authTagLength: TAG_BYTES,
        });
        decipher.setAAD(aadFor(scope, sealed.keyVersion));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
      } catch {
        throw new VaultError('DECRYPT_FAILED', 'Token could not be decrypted');
      }
    },
    async rotate(scope, sealed) {
      return vault.seal(scope, await vault.open(scope, sealed));
    },
  };
  return vault;
}

/** Dev-only key source with a random key per process. Refused outright when STAGE=pilot. */
export class LocalDevKeyProvider implements KeyProvider {
  readonly currentVersion = 'v1';
  readonly #master: Buffer;

  constructor(stage: Stage, random: (bytes: number) => Buffer = randomBytes) {
    if (stage === 'pilot') {
      throw new VaultError('KEY_REFUSED', 'LocalDevKeyProvider is refused when STAGE=pilot');
    }
    this.#master = random(KEY_BYTES);
  }

  async masterKey(version: string): Promise<Buffer> {
    if (version !== this.currentVersion) {
      throw new VaultError('KEY_UNAVAILABLE', 'Unknown key version');
    }
    return this.#master;
  }
}

/**
 * Reads master keys from SSM (SecureString, AWS managed key). `versions` maps each version label
 * to its parameter name, in order; the last one is the current version used for new seals.
 */
export class SsmKeyProvider implements KeyProvider {
  readonly currentVersion: string;
  readonly #reader: ParamReader;
  readonly #names: ReadonlyMap<string, string>;

  constructor(
    reader: ParamReader,
    versions: ReadonlyArray<readonly [string, string]> = [['v1', SSM_PARAMETERS.vaultMasterV1]],
  ) {
    const last = versions.at(-1);
    if (!last) throw new VaultError('KEY_UNAVAILABLE', 'No key versions configured');
    this.#reader = reader;
    this.#names = new Map(versions);
    this.currentVersion = last[0];
  }

  async masterKey(version: string): Promise<Buffer> {
    const name = this.#names.get(version);
    if (!name) throw new VaultError('KEY_UNAVAILABLE', 'Unknown key version');
    const value = await this.#reader.get(name);
    if (!value) throw new VaultError('KEY_UNAVAILABLE', 'Master key parameter is empty');
    return decodeMaster(Buffer.from(value, 'base64'));
  }
}
