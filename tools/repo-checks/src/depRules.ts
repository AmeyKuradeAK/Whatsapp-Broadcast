import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

/**
 * Dependency rule of plan section 3.2, enforced on every `import`/`require` in source files and on
 * the `dependencies` of every package.json:
 *
 *   core                          imports nothing from other workspace packages
 *   meta, db, security            import only core
 *   services                      imports core, meta, db, security
 *   apps/*                        import services and below
 *   web                           imports only ui (and generated API types)
 *   nothing outside packages/db   imports the DynamoDB AWS SDK clients
 *
 * Test files (and devDependencies) may additionally use `testing` and `fake-meta`, except in
 * `core`, `ui`, `web` and the tools, which stay free of them.
 *
 * shortcut: imports are found with a regex after stripping comments, so an import written inside a
 * string literal is also seen. That can only over-report, never miss a real import. Upgrade to a
 * TypeScript AST walk if false positives appear.
 */

export interface Violation {
  /** Path relative to the repo root, with forward slashes. */
  file: string;
  specifier: string;
  message: string;
}

const SCOPE = '@wbsaas/';

/** Packages every `*.test.ts` file may import in addition to the base allowance. */
const TEST_SUPPORT = ['testing', 'fake-meta'];

/** Workspace package short name (the part after `@wbsaas/`) -> short names it may import. */
const ALLOWED: Record<string, readonly string[]> = {
  core: [],
  meta: ['core'],
  db: ['core'],
  security: ['core'],
  services: ['core', 'meta', 'db', 'security'],
  'fake-meta': ['core', 'meta'],
  testing: ['core', 'meta', 'db', 'security', 'services', 'fake-meta'],
  ui: [],
  webhook: ['core', 'meta', 'db', 'security', 'services'],
  events: ['core', 'meta', 'db', 'security', 'services'],
  worker: ['core', 'meta', 'db', 'security', 'services'],
  api: ['core', 'meta', 'db', 'security', 'services'],
  cli: ['core', 'meta', 'db', 'security', 'services'],
  // Only the generated API types package (not created yet) may sit next to ui.
  web: ['ui', 'api-types'],
  infra: ['core', 'db'],
  e2e: ['core', 'meta', 'db', 'security', 'services', 'fake-meta', 'testing'],
  'repo-checks': [],
};

const NO_TEST_SUPPORT = new Set(['core', 'ui', 'web', 'repo-checks']);

/** Only this package may import these AWS SDK modules. */
const DYNAMODB_ONLY_IN = 'db';
const DYNAMODB_MODULES = [
  '@aws-sdk/lib-dynamodb',
  '@aws-sdk/client-dynamodb',
  '@aws-sdk/util-dynamodb',
  '@aws-sdk/client-dynamodb-streams',
];

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  '.turbo',
  'cdk.out',
  'coverage',
  '.git',
  '.amplify',
  '.worktrees',
  'legacy-python',
]);
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:__tests__|tests?)\//;

const IMPORT_PATTERNS = [
  /\b(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"\n]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
];

export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

export function extractSpecifiers(source: string): string[] {
  const code = stripComments(source);
  const found = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of code.matchAll(pattern)) {
      const spec = match[1];
      if (spec) found.add(spec);
    }
  }
  return [...found];
}

interface PackageInfo {
  dir: string; // repo-relative, forward slashes
  short: string;
}

function toPosix(p: string): string {
  return p.split(sep).join('/');
}

function listWorkspacePackages(root: string): PackageInfo[] {
  const out: PackageInfo[] = [];
  const groups = ['packages', 'apps', 'tools'];
  const candidates: string[] = ['infra', 'e2e'];
  for (const g of groups) {
    const gdir = join(root, g);
    if (!isDir(gdir)) continue;
    for (const name of readdirSync(gdir)) candidates.push(`${g}/${name}`);
  }
  for (const dir of candidates) {
    const pj = join(root, dir, 'package.json');
    if (!isFile(pj)) continue;
    const name = (JSON.parse(readFileSync(pj, 'utf8')) as { name?: string }).name ?? '';
    if (name.startsWith(SCOPE)) out.push({ dir, short: name.slice(SCOPE.length) });
  }
  return out;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (isDir(full)) yield* walk(full);
    else yield full;
  }
}

/** The rule that applies to one import specifier, or undefined when it is allowed. */
export function checkSpecifier(
  pkg: string,
  specifier: string,
  { testFile }: { testFile: boolean },
): string | undefined {
  if (DYNAMODB_MODULES.includes(specifier) && pkg !== DYNAMODB_ONLY_IN) {
    return `only packages/${DYNAMODB_ONLY_IN} may import ${specifier}`;
  }
  if (!specifier.startsWith(SCOPE)) return undefined;
  const target = specifier.slice(SCOPE.length).split('/')[0] ?? '';
  if (target === pkg) return undefined;
  const base = ALLOWED[pkg];
  if (!base) return `package ${SCOPE}${pkg} has no entry in the dependency rule table`;
  const extra = testFile && !NO_TEST_SUPPORT.has(pkg) ? TEST_SUPPORT : [];
  if (base.includes(target) || extra.includes(target)) return undefined;
  const allowed = [...base, ...extra];
  return `${pkg} may not import ${SCOPE}${target} (allowed: ${allowed.length ? allowed.join(', ') : 'none'})`;
}

export function checkRepo(root: string): Violation[] {
  const violations: Violation[] = [];
  for (const pkg of listWorkspacePackages(root)) {
    const pkgRoot = resolve(root, pkg.dir);

    const pj = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
      for (const dep of Object.keys(pj[field] ?? {})) {
        const message = checkSpecifier(pkg.short, dep, { testFile: field === 'devDependencies' });
        if (message) {
          violations.push({ file: `${pkg.dir}/package.json`, specifier: dep, message });
        }
      }
    }

    for (const file of walk(pkgRoot)) {
      if (!SOURCE_EXT.test(file)) continue;
      const rel = toPosix(relative(root, file));
      const testFile = TEST_FILE.test(toPosix(relative(pkgRoot, file)));
      for (const specifier of extractSpecifiers(readFileSync(file, 'utf8'))) {
        if (specifier.startsWith('.')) {
          const target = resolve(dirname(file), specifier);
          if (target !== pkgRoot && !target.startsWith(pkgRoot + sep)) {
            violations.push({
              file: rel,
              specifier,
              message: 'relative import leaves its package; import the package by name instead',
            });
          }
          continue;
        }
        const message = checkSpecifier(pkg.short, specifier, { testFile });
        if (message) violations.push({ file: rel, specifier, message });
      }
    }
  }
  return violations;
}
