// Port of the idea in legacy-python/tests/test_env_docs.py: every setting the code reads is listed
// in .env.example and in the README environment section. Names only; values are never compared.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SETTING_NAMES } from '../src/index.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
/** Test-only switches: read by test files, documented in .env.example, not by source. */
const TEST_ONLY = ['WBSAAS_REAL_AWS_TESTS'];
const ENV_READ = /process\.env\.([A-Z][A-Z0-9_]*)/g;

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(?:[cm]?[jt]sx?)$/.test(name)) out.push(full);
  }
  return out;
}

// Every environment variable name read through process.env in packages/*/src and apps/*/src.
function envReadsInSource(): Set<string> {
  const names = new Set<string>();
  for (const group of ['packages', 'apps']) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) continue;
    for (const pkg of readdirSync(groupDir)) {
      for (const file of sourceFiles(join(groupDir, pkg, 'src'))) {
        for (const match of readFileSync(file, 'utf8').matchAll(ENV_READ)) {
          if (match[1]) names.add(match[1]);
        }
      }
    }
  }
  return names;
}

function envExampleNames(): Set<string> {
  const text = readFileSync(join(root, '.env.example'), 'utf8');
  return new Set([...text.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1] ?? ''));
}

function readmeEnvironmentSection(): string {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const start = readme.indexOf('## Environment');
  expect(start, 'README needs a "## Environment" section').toBeGreaterThanOrEqual(0);
  const rest = readme.slice(start + '## Environment'.length);
  const next = rest.search(/^## /m);
  return next === -1 ? rest : rest.slice(0, next);
}

describe('environment documentation', () => {
  const required = new Set([...SETTING_NAMES, ...envReadsInSource()]);

  it('lists every setting the code reads in .env.example', () => {
    const listed = envExampleNames();
    const missing = [...required].filter((name) => !listed.has(name));
    expect(missing).toEqual([]);
  });

  it('documents every setting in the README environment section', () => {
    const section = readmeEnvironmentSection();
    const missing = [...required].filter((name) => !section.includes(`\`${name}\``));
    expect(missing).toEqual([]);
  });

  it('lists no name in .env.example that nothing reads', () => {
    const extra = [...envExampleNames()].filter(
      (name) => !required.has(name) && !TEST_ONLY.includes(name),
    );
    expect(extra).toEqual([]);
  });

  it('keeps secret values out of .env.example (names only, blank values for secrets)', () => {
    const text = readFileSync(join(root, '.env.example'), 'utf8');
    // Secrets live in SSM, so no secret name may appear in .env.example with a value.
    for (const name of ['META_APP_SECRET', 'META_VERIFY_TOKEN', 'VAULT_MASTER_KEY']) {
      expect(text).not.toMatch(new RegExp(`^${name}=.+$`, 'm'));
    }
  });
});
