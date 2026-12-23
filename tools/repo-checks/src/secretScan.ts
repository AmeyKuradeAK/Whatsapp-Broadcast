/**
 * Dependency-free secret scanner for the pre-commit hook and CI. It reports the file, line and rule
 * name only. It never prints the matched text.
 *
 * shortcut: a handful of high-signal patterns, not entropy analysis. Add gitleaks or similar when
 * the team grows. A line containing `secret-scan:allow` is skipped (use for documented fakes).
 */

export interface Finding {
  file: string;
  line: number;
  rule: string;
}

interface Rule {
  name: string;
  pattern: RegExp;
}

const RULES: Rule[] = [
  { name: 'AWS access key id', pattern: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[A-Z0-9]{16}\b/ },
  {
    name: 'AWS secret access key',
    pattern: /aws_?secret_?access_?key["']?\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}\b/i,
  },
  { name: 'Meta access token (EAA...)', pattern: /\bEAA[A-Za-z0-9]{20,}/ },
  {
    name: 'private key block',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/,
  },
  {
    name: 'long hex or base64 value assigned to a secret-like name',
    pattern:
      /\b[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PEPPER|APP_SECRET)[A-Z0-9_]*\s*=\s*["']?[A-Za-z0-9+/_-]{32,}={0,2}["']?\s*$/m,
  },
];

const ENV_FILE = /(?:^|\/)\.env(?:\.[^/]+)?$/;
const ENV_TEMPLATE = /(?:^|\/)\.env\.(?:example|sample|template)$/;
const ENV_ASSIGNMENT = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*\S/;
const ALLOW_MARKER = 'secret-scan:allow';

/** Paths that are never scanned: dependency trees, lock files, the frozen Python test fixtures. */
export function isIgnoredPath(path: string): boolean {
  return (
    /(?:^|\/)node_modules\//.test(path) ||
    /(?:^|\/)pnpm-lock\.yaml$/.test(path) ||
    path.startsWith('legacy-python/tests/')
  );
}

export function scanText(path: string, text: string): Finding[] {
  const findings: Finding[] = [];
  const isEnvFile = ENV_FILE.test(path) && !ENV_TEMPLATE.test(path);
  if (isEnvFile) {
    // A real .env file must never be committed; any assignment counts as .env content.
    const lines = text.split('\n');
    const idx = lines.findIndex((l) => ENV_ASSIGNMENT.test(l));
    findings.push({
      file: path,
      line: idx >= 0 ? idx + 1 : 1,
      rule: '.env file must not be committed',
    });
    return findings;
  }
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (line.includes(ALLOW_MARKER)) return;
    for (const rule of RULES) {
      if (rule.pattern.test(line)) findings.push({ file: path, line: i + 1, rule: rule.name });
    }
  });
  return findings;
}

/** `.env` style files are reported by name alone; this checks a path without reading content. */
export function isForbiddenEnvPath(path: string): boolean {
  return ENV_FILE.test(path) && !ENV_TEMPLATE.test(path);
}
