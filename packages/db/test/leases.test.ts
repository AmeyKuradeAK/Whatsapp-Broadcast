import { describe, expect, it } from 'vitest';
import { acquireLease, type DataClient, releaseLease, renewLease } from '../src/index.ts';
import { setup } from './helpers.ts';

const SCOPE = 'ACC#A1';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('leases (port of test_database: lease claim, complete, release)', () => {
  it('the first owner gets the lease and a second owner is refused while it is live', async () => {
    const { db } = setup();
    const platform = db.platform();
    expect(await acquireLease(platform, SCOPE, 'worker-1', 120, { clock: () => new Date() })).toBe(
      true,
    );
    expect(await acquireLease(platform, SCOPE, 'worker-2', 120, { clock: () => new Date() })).toBe(
      false,
    );
  });

  it('an expired lease can be taken over', async () => {
    const { db, clock } = setup();
    const platform = db.platform();
    expect(await acquireLease(platform, SCOPE, 'worker-1', 120, { clock: clock.now })).toBe(true);
    clock.advanceMs(121_000);
    expect(await acquireLease(platform, SCOPE, 'worker-2', 120, { clock: clock.now })).toBe(true);
    expect(await acquireLease(platform, SCOPE, 'worker-1', 120, { clock: clock.now })).toBe(false);
  });

  it('only the owner can renew, and renewing extends the lease', async () => {
    const { db, clock } = setup();
    const platform = db.platform();
    await acquireLease(platform, SCOPE, 'worker-1', 120, { clock: clock.now });
    clock.advanceMs(100_000);
    expect(await renewLease(platform, SCOPE, 'worker-2', 120, { clock: clock.now })).toBe(false);
    expect(await renewLease(platform, SCOPE, 'worker-1', 120, { clock: clock.now })).toBe(true);
    clock.advanceMs(100_000);
    expect(await acquireLease(platform, SCOPE, 'worker-2', 120, { clock: clock.now })).toBe(false);
  });

  it('renewing after expiry fails, so the owner must re-acquire', async () => {
    const { db, clock } = setup();
    const platform = db.platform();
    await acquireLease(platform, SCOPE, 'worker-1', 120, { clock: clock.now });
    clock.advanceMs(121_000);
    expect(await renewLease(platform, SCOPE, 'worker-1', 120, { clock: clock.now })).toBe(false);
  });

  it('release frees the lease for an immediate re-claim, and only the owner may release', async () => {
    const { db, clock } = setup();
    const platform = db.platform();
    await acquireLease(platform, SCOPE, 'worker-1', 120, { clock: clock.now });
    expect(await releaseLease(platform, SCOPE, 'worker-2')).toBe(false);
    expect(await releaseLease(platform, SCOPE, 'worker-1')).toBe(true);
    expect(await acquireLease(platform, SCOPE, 'worker-2', 120, { clock: clock.now })).toBe(true);
  });

  it('exactly one of five concurrent acquirers wins, even when each write takes a turn', async () => {
    const { db, ddb } = setup((engine: { client: DataClient }) => {
      const slow: DataClient = {
        ...engine.client,
        async put(input) {
          await tick();
          return engine.client.put(input);
        },
        async update(input) {
          await tick();
          return engine.client.update(input);
        },
        async delete(input) {
          await tick();
          return engine.client.delete(input);
        },
      };
      return slow;
    });
    const platform = db.platform();
    const results = await Promise.all(
      ['w1', 'w2', 'w3', 'w4', 'w5'].map((owner) => acquireLease(platform, SCOPE, owner, 120)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(ddb.inspect.itemCount(ddb.tableName)).toBe(1);
  });
});
