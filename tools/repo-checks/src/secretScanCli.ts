import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isForbiddenEnvPath, isIgnoredPath, scanText } from './secretScan.ts';

// Usage: secretScanCli.ts [--staged]
//   default  scan every tracked file (CI)
//   --staged scan the staged version of added/changed files (pre-commit hook)
const staged = process.argv.includes('--staged');

function git(args: string[]): Buffer {
  return execFileSync('git', args, { maxBuffer: 256 * 1024 * 1024 });
}

const names = (
  staged
    ? git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])
    : git(['ls-files', '-z'])
)
  .toString('utf8')
  .split('\0')
  .filter(Boolean);

let bad = 0;
for (const name of names) {
  if (isIgnoredPath(name)) continue;
  if (isForbiddenEnvPath(name)) {
    console.error(`${name}: .env file must not be committed`);
    bad++;
    continue;
  }
  let content: Buffer;
  try {
    content = staged ? git(['show', `:${name}`]) : readFileSync(name);
  } catch {
    continue; // deleted or unreadable
  }
  if (content.length > 2_000_000 || content.includes(0)) continue; // binary or huge
  for (const f of scanText(name, content.toString('utf8'))) {
    console.error(`${f.file}:${f.line}: ${f.rule}`);
    bad++;
  }
}

if (bad > 0) {
  console.error(
    `secret scan: ${bad} finding(s). Remove the secret (and rotate it if it was real).`,
  );
  process.exit(1);
}
console.log(`secret scan: ok (${names.length} file(s))`);
