// SSM Parameter Store reader. The reader talks through a minimal injected `send`, so tests
// use a fake and never reach AWS. Only createAwsSsmClient imports the SDK.

import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { type Clock, systemClock } from '@wbsaas/core';
import type { ParamReader } from './config.ts';

/** The one AWS region this project may use (rules section 1). Never taken from the environment. */
export const PROJECT_REGION = 'ap-south-1';

/** Minimal GetParameter surface: the shape of the command input, and the response value. */
export interface SsmGetParameterInput {
  input: { Name: string; WithDecryption: boolean };
}

export interface SsmSendClient {
  send(
    command: SsmGetParameterInput,
  ): Promise<{ Parameter?: { Value?: string | undefined } | undefined }>;
}

export interface SsmParamReaderOptions {
  /** Cache lifetime per parameter in milliseconds. 0 disables the cache. Default 5 minutes. */
  ttlMs?: number;
  now?: Clock;
}

const DEFAULT_TTL_MS = 5 * 60 * 1000;

/**
 * Read SSM values with an in-memory cache. Only SecureString values are decrypted, and only by
 * the caller's own IAM role. Failed reads are not cached, so a retry can succeed.
 */
export function createSsmParamReader(
  client: SsmSendClient,
  options: SsmParamReaderOptions = {},
): ParamReader {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? systemClock;
  const cache = new Map<string, { value: string | undefined; expiresAt: number }>();

  return {
    async get(name: string): Promise<string | undefined> {
      const nowMs = now().getTime();
      const hit = cache.get(name);
      if (ttlMs > 0 && hit && hit.expiresAt > nowMs) return hit.value;

      const response = await client.send({ input: { Name: name, WithDecryption: true } });
      const value = response.Parameter?.Value;
      if (ttlMs > 0) cache.set(name, { value, expiresAt: nowMs + ttlMs });
      return value;
    },
  };
}

/** The real client, pinned to ap-south-1. Used by the Lambda entry points and by TASK-09 scripts. */
export function createAwsSsmClient(): SsmSendClient {
  const client = new SSMClient({ region: PROJECT_REGION });
  return {
    send: (command) => client.send(new GetParameterCommand(command.input)),
  };
}
