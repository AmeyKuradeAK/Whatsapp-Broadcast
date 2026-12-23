import { fileURLToPath } from 'node:url';
import { checkRepo } from './depRules.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const violations = checkRepo(root);

if (violations.length > 0) {
  console.error(`dependency rule: ${violations.length} violation(s)`);
  for (const v of violations) console.error(`  ${v.file}: '${v.specifier}': ${v.message}`);
  process.exit(1);
}
console.log('dependency rule: ok');
