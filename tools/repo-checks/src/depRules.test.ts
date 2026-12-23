import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkRepo, checkSpecifier, extractSpecifiers } from './depRules.ts';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const made: string[] = [];

/** Build a throwaway repo: files maps repo-relative path -> content. */
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'wbsaas-deps-'));
  made.push(root);
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}
const pkg = (name: string, extra: object = {}) =>
  JSON.stringify({ name: `@wbsaas/${name}`, ...extra });
// Built from a variable so this test file itself holds no literal forbidden import.
const imp = (spec: string) => `import x from '${spec}';\nexport default x;\n`;

afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('dependency rule', () => {
  it('the real workspace has no violations', () => {
    expect(checkRepo(repoRoot)).toEqual([]);
  });

  it('fails when core imports another package', () => {
    const root = fixture({
      'packages/core/package.json': pkg('core'),
      'packages/core/src/a.ts': imp('@wbsaas/db'),
      'packages/db/package.json': pkg('db'),
    });
    const v = checkRepo(root);
    expect(v).toHaveLength(1);
    expect(v[0]?.file).toBe('packages/core/src/a.ts');
    expect(v[0]?.message).toContain('core may not import @wbsaas/db');
  });

  it('fails when a package other than db imports the DynamoDB clients', () => {
    const root = fixture({
      'packages/services/package.json': pkg('services'),
      'packages/services/src/a.ts': imp('@aws-sdk/lib-dynamodb'),
      'packages/services/src/b.ts': imp('@aws-sdk/client-dynamodb'),
      'packages/db/package.json': pkg('db'),
      'packages/db/src/ok.ts': imp('@aws-sdk/lib-dynamodb'),
    });
    const files = checkRepo(root).map((v) => v.file);
    expect(files.sort()).toEqual(['packages/services/src/a.ts', 'packages/services/src/b.ts']);
  });

  it('fails on a dependency declared in package.json', () => {
    const root = fixture({
      'packages/meta/package.json': pkg('meta', { dependencies: { '@wbsaas/services': '*' } }),
      'packages/services/package.json': pkg('services'),
    });
    expect(checkRepo(root)[0]?.file).toBe('packages/meta/package.json');
  });

  it('fails on a relative import that leaves the package', () => {
    const root = fixture({
      'packages/meta/package.json': pkg('meta'),
      'packages/meta/src/a.ts': imp('../../db/src/x.ts'),
    });
    expect(checkRepo(root)[0]?.message).toContain('leaves its package');
  });

  it('web may import ui but not services', () => {
    expect(checkSpecifier('web', '@wbsaas/ui', { testFile: false })).toBeUndefined();
    expect(checkSpecifier('web', '@wbsaas/services', { testFile: false })).toBeDefined();
  });

  it('test files may use testing and fake-meta, source files may not', () => {
    expect(checkSpecifier('services', '@wbsaas/testing', { testFile: true })).toBeUndefined();
    expect(checkSpecifier('services', '@wbsaas/testing', { testFile: false })).toBeDefined();
    expect(checkSpecifier('core', '@wbsaas/testing', { testFile: true })).toBeDefined();
  });

  it('extracts import, export-from, dynamic import and require, ignoring comments', () => {
    const src = [
      "import a from 'one';",
      "import type { B } from 'two';",
      "export * from 'three';",
      "const c = await import('four');",
      "const d = require('five');",
      "import 'six';",
      "// import nope from 'seven';",
      "/* import nope from 'eight'; */",
    ].join('\n');
    expect(extractSpecifiers(src).sort()).toEqual(['five', 'four', 'one', 'six', 'three', 'two']);
  });
});
