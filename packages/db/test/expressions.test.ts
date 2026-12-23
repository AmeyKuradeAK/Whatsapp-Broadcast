import { describe, expect, it } from 'vitest';
import { expr } from '../src/index.ts';

describe('expression builders', () => {
  it('puts every attribute name behind a #placeholder and every value behind a :placeholder', () => {
    const e = expr.compare('status', '=', 'sent');
    expect(e.expression).toMatch(/^#status = :v\d+$/);
    expect(e.names).toEqual({ '#status': 'status' });
    expect(Object.values(e.values)).toEqual(['sent']);
  });

  it('combines expressions built apart without placeholder collisions', () => {
    const a = expr.attributeNotExists('pk');
    const b = expr.compare('ttl', '>', 100);
    const both = expr.or(a, b);
    expect(Object.keys(both.values)).toHaveLength(1);
    expect(both.expression).toBe(`(${a.expression}) OR (${b.expression})`);
    expect(both.names).toEqual({ '#pk': 'pk', '#ttl': 'ttl' });
  });

  it('two comparisons on the same attribute keep separate value placeholders', () => {
    const e = expr.and(expr.compare('rank', '<', 2), expr.compare('rank', '<', 3));
    expect(Object.keys(e.values)).toHaveLength(2);
    expect(new Set(Object.keys(e.values)).size).toBe(2);
  });

  it('rejects an attribute name that is not a plain identifier', () => {
    expect(() => expr.compare('a b', '=', 1)).toThrow(/identifier/);
    expect(() => expr.attributeExists('x;DROP')).toThrow(/identifier/);
  });

  it('rejects an undefined value, which the SDK would silently drop', () => {
    expect(() => expr.compare('x', '=', undefined)).toThrow(/undefined/);
    expect(() => expr.update({ set: { x: undefined } })).toThrow(/undefined/);
  });

  it('builds SET, ADD and REMOVE clauses in that order and refuses an empty update', () => {
    const u = expr.update({ set: { status: 'sent' }, add: { count: 1 }, remove: ['tmp'] });
    expect(u.expression).toMatch(/^SET #status = :v\d+ ADD #count :v\d+ REMOVE #tmp$/);
    expect(u.names).toEqual({ '#status': 'status', '#count': 'count', '#tmp': 'tmp' });
    expect(() => expr.update({})).toThrow(/at least one change/);
  });

  it('begins_with uses the prefix as a value', () => {
    const e = expr.beginsWith('sk', 'CMP#');
    expect(e.expression).toMatch(/^begins_with\(#sk, :v\d+\)$/);
    expect(Object.values(e.values)).toEqual(['CMP#']);
  });
});
