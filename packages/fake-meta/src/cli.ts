// Serves the fake Meta API on 127.0.0.1 until the process is stopped (Ctrl+C).
// Usage: pnpm --filter @wbsaas/fake-meta fake-meta -- --port 8787
import { parseArgs } from 'node:util';
import { createFakeMeta } from './server.ts';

const { values } = parseArgs({
  options: { port: { type: 'string' } },
});

const port = Number.parseInt(values.port ?? '8787', 10);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error('--port must be a whole number from 0 to 65535');
}

const fake = await createFakeMeta({ port });
console.log(`fake Meta listening at ${fake.baseUrl} (Graph path /v27.0/...)`);

const stop = (): void => {
  fake.close().finally(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
