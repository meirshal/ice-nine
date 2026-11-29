/**
 * Vite `?raw` imports (used by the order-extraction workflow to embed the
 * committed print-rfq fixture docs as its zero-infra fallback seed). Both
 * pipelines that consume src/ are Vite-based (flue build + vitest), so the
 * suffix resolves at build time; this declaration is for tsc only.
 */
declare module '*.md?raw' {
  const text: string;
  export default text;
}
