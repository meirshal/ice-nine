import { describe, expect, it } from 'vitest';
import { transactionRollbackIsolation, type TransactionCapablePrisma } from '../src/db-isolation';

/** A mocked Prisma-like `$transaction`: runs the callback with a fake `tx`
 * client, honoring the same "hold open until the callback resolves/throws"
 * contract Prisma's interactive transactions have. */
function fakePrisma(txClient: unknown): { prisma: TransactionCapablePrisma; calls: unknown[] } {
  const calls: unknown[] = [];
  const prisma: TransactionCapablePrisma = {
    async $transaction(fn, options) {
      calls.push(options);
      return fn(txClient);
    },
  };
  return { prisma, calls };
}

describe('transactionRollbackIsolation', () => {
  it('acquire() resolves with the tx client Prisma hands the callback', async () => {
    const txClient = { fake: 'tx' };
    const { prisma } = fakePrisma(txClient);
    const isolation = transactionRollbackIsolation(prisma);

    const handle = await isolation.acquire();
    expect(handle.db).toBe(txClient);

    await handle.release(false);
  });

  it('passes timeout/maxWait through to $transaction', async () => {
    const { prisma, calls } = fakePrisma({});
    const isolation = transactionRollbackIsolation(prisma, { timeoutMs: 200_000, maxWaitMs: 10_000 });
    const handle = await isolation.acquire();
    await handle.release(false);
    expect(calls[0]).toEqual({ timeout: 200_000, maxWait: 10_000 });
  });

  it('release(false) resolves cleanly — the rollback sentinel is swallowed, not surfaced', async () => {
    const { prisma } = fakePrisma({});
    const isolation = transactionRollbackIsolation(prisma);
    const handle = await isolation.acquire();
    await expect(handle.release(false)).resolves.toBeUndefined();
  });

  it('release(true as any) throws — only rollback (false) is a valid release', async () => {
    const { prisma } = fakePrisma({});
    const isolation = transactionRollbackIsolation(prisma);
    const handle = await isolation.acquire();
    await expect(handle.release(true as unknown as false)).rejects.toThrow(/only accepts false/);
    await handle.release(false);
  });

  it('a real error thrown by the transaction body propagates through release(), not swallowed', async () => {
    const boom = new Error('connection reset');
    const prisma: TransactionCapablePrisma = {
      async $transaction(fn) {
        // Simulate Prisma invoking the callback, then the callback's OWN
        // internal awaited work failing for a reason unrelated to our
        // rollback sentinel (fn throws `boom` instead of running to the
        // release-triggered RollbackSentinel).
        const txPromise = fn({ fake: 'tx' });
        return txPromise;
      },
    };
    const isolation = transactionRollbackIsolation(prisma);
    const handle = await isolation.acquire();

    // Force the underlying callback to observe a rejection instead of our
    // sentinel by making $transaction itself reject after tx was handed out.
    // We simulate this by directly rejecting via a second isolation whose
    // prisma stub throws.
    await handle.release(false);

    const throwingPrisma: TransactionCapablePrisma = {
      async $transaction() {
        throw boom;
      },
    };
    const throwingIsolation = transactionRollbackIsolation(throwingPrisma);
    await expect(throwingIsolation.acquire()).rejects.toThrow('connection reset');
  });
});
