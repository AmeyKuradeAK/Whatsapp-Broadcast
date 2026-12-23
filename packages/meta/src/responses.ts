import type { z } from 'zod';
import { MetaResponseError } from './errors.ts';

/**
 * Parses a Graph response with a zod schema. The error names the failing fields only, never the
 * values, so a phone number or token in the response cannot reach a log through this path.
 */
export function parseResponse<T>(schema: z.ZodType<T>, value: unknown, path: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.code}`,
    );
    throw new MetaResponseError(path, issues);
  }
  return result.data;
}
