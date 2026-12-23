import { describe, expect, it } from 'vitest';
import {
  createSsmParamReader,
  type SsmGetParameterInput,
  type SsmSendClient,
} from '../src/index.ts';

function fakeSsm(values: Record<string, string>) {
  const inputs: SsmGetParameterInput['input'][] = [];
  let failNext = false;
  const client: SsmSendClient = {
    async send(command) {
      inputs.push(command.input);
      if (failNext) {
        failNext = false;
        throw new Error('throttled');
      }
      const value = values[command.input.Name];
      return { Parameter: value === undefined ? undefined : { Value: value } };
    },
  };
  return {
    client,
    inputs,
    failOnce() {
      failNext = true;
    },
  };
}

describe('createSsmParamReader', () => {
  it('asks for decryption and returns the value', async () => {
    const ssm = fakeSsm({ '/wbsaas/pilot/meta/app-id': '42' });
    const reader = createSsmParamReader(ssm.client);
    expect(await reader.get('/wbsaas/pilot/meta/app-id')).toBe('42');
    expect(ssm.inputs).toEqual([{ Name: '/wbsaas/pilot/meta/app-id', WithDecryption: true }]);
  });

  it('returns undefined for a missing parameter', async () => {
    const reader = createSsmParamReader(fakeSsm({}).client);
    expect(await reader.get('/wbsaas/pilot/none')).toBeUndefined();
  });

  it('caches for the TTL, then reads again', async () => {
    let nowMs = 0;
    const ssm = fakeSsm({ '/p': 'one' });
    const reader = createSsmParamReader(ssm.client, {
      ttlMs: 5 * 60 * 1000,
      now: () => new Date(nowMs),
    });
    await reader.get('/p');
    await reader.get('/p');
    expect(ssm.inputs).toHaveLength(1);
    nowMs += 5 * 60 * 1000;
    await reader.get('/p');
    expect(ssm.inputs).toHaveLength(2);
  });

  it('with ttlMs 0 never caches', async () => {
    const ssm = fakeSsm({ '/p': 'one' });
    const reader = createSsmParamReader(ssm.client, { ttlMs: 0 });
    await reader.get('/p');
    await reader.get('/p');
    expect(ssm.inputs).toHaveLength(2);
  });

  it('does not cache a failed read, so the next call can succeed', async () => {
    const ssm = fakeSsm({ '/p': 'one' });
    const reader = createSsmParamReader(ssm.client);
    ssm.failOnce();
    await expect(reader.get('/p')).rejects.toThrow('throttled');
    expect(await reader.get('/p')).toBe('one');
    expect(ssm.inputs).toHaveLength(2);
  });
});
