/**
 * DB isolation for replayed tools — RECOMMEND (b) transaction
 * rollback. Uses the app's existing `HYPERDRIVE`-backed `PrismaClient`
 * as-is; no new secret, no second driver path. A Prisma interactive
 * transaction (`$transaction(async tx => ..., { timeout, maxWait })`) pins
 * one pooled connection for the duration of a replayed episode; the
 * transaction is always rolled back (never committed) so every write a
 * replayed tool makes disappears when the episode ends — "guaranteed:
 * dropped connection ⇒ Postgres auto-rollback".
 *
 * Shipped as a seam (`DbIsolation`), not a hardcode, so client apps can swap
 * in a different strategy (e.g. an ephemeral Neon branch, documented as the
 * escape hatch for episodes that outlive a practical transaction) without
 * touching call sites.
 */

/** Minimal interactive-transaction surface this module depends on — matches
 * `PrismaClient['$transaction']`'s callback-form overload structurally, so
 * tests can pass a stub without importing the real Prisma client. */
export interface TransactionCapablePrisma {
  $transaction<T>(
    fn: (tx: unknown) => Promise<T>,
    options?: { timeout?: number; maxWait?: number },
  ): Promise<T>;
}

export interface DbIsolationHandle<TDb = unknown> {
  db: TDb;
  /** Ends the isolated transaction. Always rolls back — `commit` accepts
   * `false` only; there is no
   * commit path because replayed tool traffic must never persist. */
  release(commit: false): Promise<void>;
}

export interface DbIsolation<TDb = unknown> {
  acquire(): Promise<DbIsolationHandle<TDb>>;
}

/** Interactive-transaction timeout margin above the episode's own budget —
 * gives Prisma/Postgres headroom to actually observe our rollback signal
 * before the transaction's own timeout would kill it uncleanly. */
export const DB_ISOLATION_TIMEOUT_MARGIN_MS = 15_000;

/** A sentinel error thrown INSIDE the transaction callback to force Postgres
 * to roll back. Never escapes `acquire()`/`release()` — `release()` swallows
 * it; only a genuinely different error (a real failure inside the
 * transaction, surfaced by the tx client throwing) propagates. */
class RollbackSentinel extends Error {
  constructor() {
    super('feedback-runtime: replay transaction rollback sentinel (expected, not a real error)');
    this.name = 'RollbackSentinel';
  }
}

/**
 * The canonical begin/expose/wait/rollback pattern for turning Prisma's
 * callback-shaped `$transaction` into an acquire/release handle: start the
 * transaction, hand the `tx` client out through a promise the outer
 * `acquire()` awaits, then block the transaction's own async callback on a
 * second promise that `release()` resolves — at which point the callback
 * throws `RollbackSentinel` to force Postgres to roll back everything the
 * caller did with `tx`. The sentinel is caught here so `release()` (and the
 * `$transaction()` call sitting behind it) never rejects on the expected
 * path; any OTHER error thrown inside the transaction (e.g. a query failure)
 * propagates through `$transaction()`'s rejection and is re-thrown to
 * whichever of `acquire()`/`release()` is awaiting at the time.
 *
 * `timeout` should be set to at least the caller's episode timeout budget
 * (`EVAL_EPISODE_TIMEOUT_MS`, defined in `eval-run.ts`/T3) plus
 * `DB_ISOLATION_TIMEOUT_MARGIN_MS` — Prisma's interactive-transaction
 * default `timeout` is 5s, far too short for a multi-turn agentic episode
 * holding the transaction open.
 */
export function transactionRollbackIsolation<TDb = unknown>(
  prisma: TransactionCapablePrisma,
  options: { timeoutMs?: number; maxWaitMs?: number } = {},
): DbIsolation<TDb> {
  return {
    async acquire(): Promise<DbIsolationHandle<TDb>> {
      let resolveTx!: (tx: TDb) => void;
      let rejectAcquire!: (err: unknown) => void;
      const txReady = new Promise<TDb>((resolve, reject) => {
        resolveTx = resolve;
        rejectAcquire = reject;
      });

      let resolveRelease!: () => void;
      const releaseSignal = new Promise<void>((resolve) => {
        resolveRelease = resolve;
      });

      // Runs concurrently with `acquire()`'s return below — `txReady`
      // resolves as soon as Prisma hands us `tx`, well before this whole
      // promise itself settles (it only settles after rollback).
      const txPromise = prisma.$transaction(
        async (tx) => {
          resolveTx(tx as TDb);
          await releaseSignal;
          throw new RollbackSentinel();
        },
        {
          timeout: options.timeoutMs,
          maxWait: options.maxWaitMs,
        },
      );

      // Attach a handler SYNCHRONOUSLY (before any `await` below) so
      // `txPromise` is never observed as an unhandled rejection — a real
      // error (query failure, timeout, `$transaction` itself throwing
      // before the callback ever runs, etc.) is forwarded to whichever
      // side (`acquire()` via `rejectAcquire`, or `release()` via its own
      // `await txPromise` below) is still waiting. This handler
      // deliberately does NOT rethrow — it's a side-channel notification,
      // not a promise chain `release()` depends on.
      txPromise.catch((err) => {
        if (err instanceof RollbackSentinel) return;
        rejectAcquire(err);
      });

      const db = await txReady;

      return {
        db,
        async release(commit: false) {
          if (commit !== false) {
            throw new Error('transactionRollbackIsolation: release(commit) only accepts false — replayed writes are never committed');
          }
          resolveRelease();
          try {
            await txPromise;
          } catch (err) {
            if (err instanceof RollbackSentinel) return;
            throw err;
          }
        },
      };
    },
  };
}
