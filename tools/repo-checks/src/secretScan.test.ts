import { describe, expect, it } from 'vitest';
import { isForbiddenEnvPath, scanText } from './secretScan.ts';

// Fake secrets are assembled at run time so this file does not trip the scanner itself.
const awsKey = `${'AKIA'}${'ABCDEFGHIJKLMNOP'}`;
const metaToken = `${'EA'}${'A'}${'x'.repeat(40)}`;
const pem = `-----${'BEGIN'} RSA PRIVATE KEY-----`;

describe('secret scan', () => {
  it('flags an AWS access key id without echoing it', () => {
    const f = scanText('src/a.ts', `const k = '${awsKey}';`);
    expect(f).toEqual([{ file: 'src/a.ts', line: 1, rule: 'AWS access key id' }]);
  });

  it('flags a Meta token and a private key block', () => {
    expect(scanText('a.ts', `x = "${metaToken}"`)[0]?.rule).toContain('Meta');
    expect(scanText('k.txt', `a\n${pem}\n`)[0]).toMatchObject({
      line: 2,
      rule: 'private key block',
    });
  });

  it('flags secret-like assignments with a long value only', () => {
    expect(scanText('a.sh', `APP_SECRET=${'a1'.repeat(20)}`)).toHaveLength(1);
    expect(scanText('a.sh', 'APP_SECRET=changeme')).toHaveLength(0);
  });

  it('flags .env files but not templates', () => {
    expect(scanText('.env', 'A=1\n')[0]?.rule).toContain('.env');
    expect(scanText('apps/api/.env.local', 'A=1\n')).toHaveLength(1);
    expect(scanText('.env.example', 'A=\n')).toEqual([]);
    expect(isForbiddenEnvPath('legacy-python/.env.example')).toBe(false);
    expect(isForbiddenEnvPath('x/.env.production')).toBe(true);
  });

  it('honours the allow marker', () => {
    expect(scanText('a.ts', `'${awsKey}' // secret-scan:allow`)).toEqual([]);
  });
});
