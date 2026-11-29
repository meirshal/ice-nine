/**
 * Test-only shim for `cloudflare:workers`.
 *
 * Node's resolver can't see Cloudflare's virtual `cloudflare:workers` module.
 * The vitest config aliases imports of that specifier to this file so the
 * agent-1 Worker entry (`src/app.ts`) loads cleanly under the Node test
 * environment. The shim provides just enough surface for the stub DO classes
 * in `app.ts` to be defined — it does NOT attempt to emulate Durable Object
 * runtime semantics.
 */

/**
 * Minimal stand-in for Cloudflare's `DurableObject` class. The real class is
 * implemented in C++ and exposed by the workerd runtime; here we just give
 * the test a constructible class that records the wiring args.
 */
export class DurableObject<TEnv = unknown> {
  constructor(
    protected readonly ctx: unknown,
    protected readonly env: TEnv,
  ) {}
}

/**
 * Minimal stand-in for `RpcTarget`, used by `@cloudflare/codemode`'s
 * `ToolDispatcher` (imported transitively via the cloudflare-shell
 * connector). Tests don't exercise RPC dispatch — we just need the class to
 * be constructible at import time.
 */
export class RpcTarget {}

/**
 * Minimal stand-in for `WorkerEntrypoint`. `@cloudflare/codemode` references
 * this only inside a string template (the sandboxed `executor.js` source),
 * but a few other Cloudflare packages may import it at module scope.
 */
export class WorkerEntrypoint<TEnv = unknown> {
  constructor(
    protected readonly ctx: unknown,
    protected readonly env: TEnv,
  ) {}
}

/**
 * `cloudflare:workers` exposes a module-level `env` object on the real
 * runtime — populated by wrangler with the Worker's bindings. The runtime
 * configuration in `src/runtime-config.ts` imports it eagerly to probe for
 * `env.AI`. Under tests we provide an empty object so the probe is a no-op
 * (and the conditional Cloudflare AI provider registration is skipped).
 */
export const env: Record<string, unknown> = {};
