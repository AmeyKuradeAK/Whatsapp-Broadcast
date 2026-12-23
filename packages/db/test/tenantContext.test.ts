import { describe, expect, it } from 'vitest';
import { currentTenant, NoTenantContextError, runWithTenant, tenantContext } from '../src/index.ts';

const TID = 'K7M2Q9XW3ABC';
const actor = { kind: 'system' as const, id: 'test' };

describe('tenantContext', () => {
  it('accepts a 12-character Crockford tenant id and rejects anything else', () => {
    expect(tenantContext({ tenantId: TID, actor }).tenantId).toBe(TID);
    expect(() => tenantContext({ tenantId: 'short', actor })).toThrow(RangeError);
    expect(() => tenantContext({ tenantId: 'k7m2q9xw3abc', actor })).toThrow(RangeError);
    expect(() => tenantContext({ tenantId: 'K7M2Q9XW3ABI', actor })).toThrow(RangeError);
  });

  it('keeps an optional account id when one is given', () => {
    expect(tenantContext({ tenantId: TID, accountId: 'A1', actor }).accountId).toBe('A1');
    expect(tenantContext({ tenantId: TID, actor })).not.toHaveProperty('accountId');
  });

  it('reads the bound context and throws NoTenantContextError outside one', async () => {
    expect(() => currentTenant()).toThrow(NoTenantContextError);
    await runWithTenant(tenantContext({ tenantId: TID, actor }), async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(currentTenant().tenantId).toBe(TID);
    });
    expect(() => currentTenant()).toThrow(NoTenantContextError);
  });

  it('an inner binding replaces the outer one only inside its own call', () => {
    const outer = tenantContext({ tenantId: TID, actor });
    const inner = tenantContext({ tenantId: 'Z9Z9Z9Z9Z9Z9', actor });
    runWithTenant(outer, () => {
      runWithTenant(inner, () => expect(currentTenant().tenantId).toBe('Z9Z9Z9Z9Z9Z9'));
      expect(currentTenant().tenantId).toBe(TID);
    });
  });
});
