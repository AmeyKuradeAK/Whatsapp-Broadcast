// Prints the classifier result for two Meta codes. Run with `pnpm --filter @wbsaas/core demo:classify`.
import { classifyMetaError } from '../src/index.ts';

for (const code of [131049, 135000]) {
  const result = classifyMetaError(code);
  console.log(
    `${code} -> ${result.kind} retryable=${result.retryable} deferSeconds=${result.deferSeconds} pauseAll=${result.pauseAll} alert=${result.alert}`,
  );
}
