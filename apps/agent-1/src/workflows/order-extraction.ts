/**
 * Order-extraction workflow — the template's "realistic agent"
 * example: an email + PDF print-shop RFQ is extracted into a structured,
 * confidence- and citation-carrying proposal, deterministically validated
 * against the shop catalog, and parked as a PENDING ExtractionReview row for
 * a human to approve on web-app-1's /review surface.
 *
 * Replay-safe by construction (spec amendment #9): world-state enters at
 * session start via the harness pre-step below, never via mid-loop side
 * effects —
 *   1. Seed: R2 `workspace-seed/print-rfq/` when populated; else committed
 *      fixtures. Both SKIP any file already present, so an eval replay
 *      (workspace pre-seeded from the frozen episode, BUCKET stripped)
 *      keeps its frozen bytes.
 *   2. Parse: deterministic `unpdf` extraction writes /order.extracted.txt
 *      beside the binary — parsing is infra, not agent work,
 *      and replay never depends on the parser re-running identically.
 *   3. Agent: real tool loop, answer via Flue typed result (valibot schema
 *      is the contract — see src/lib/extraction-schema.ts).
 *   4. Validate: WORKFLOW CODE runs the pure catalog validator and attaches
 *      `warnings` (rules compute; the agent extracts and explains).
 *   5. Gate: write a `pending` ExtractionReview row (skipped when HYPERDRIVE
 *      is absent — the eval-run glue strips it for replays).
 */
import { createAgent } from '@flue/runtime';
import type { FlueContext, WorkflowRouteHandler } from '@flue/runtime';
import type { Workspace } from '@cloudflare/shell';
import { basicTools, webFetchTool } from '@ice-nine/agent-tools';
import { createPrismaClient } from '@ice-nine/database';
import { newSpanContext, resolveOtelConfig, TelemetryBuffer } from '@ice-nine/otel';
import { promptVersion } from '../observability';
import {
  getDefaultWorkspace,
  getShellSandbox,
  hydrateFromBucket,
} from '../connectors/cloudflare-shell';
import { verifyAccess } from '../lib/access';
import { AgentExtractionSchema, gapKeysOf, type ExtractionResult } from '../lib/extraction-schema';
import { validateJobs, type Catalog } from '../lib/catalog-validator';
import { ORDER_PDF_BASE64 } from '../generated/order-pdf.b64';
import { extractPdfText } from '../lib/pdf-extract';
import orderEmail from '../../fixtures/print-rfq/order-email.md?raw';
import stockList from '../../fixtures/print-rfq/stock-list.md?raw';
import catalogJson from '../../fixtures/catalog.json';
import type { Env } from '../env';

/** Objects under this R2 prefix are copied into the workspace before the
 * agent runs — same convention as periodic-summary, scoped per doc set. */
const SEED_PREFIX = 'workspace-seed/print-rfq/';

/** JSON body accepted by `POST /agent/workflows/order-extraction`. */
export interface OrderExtractionInput {
  trigger: 'http' | 'cron';
  payload?: { docSet?: string };
}

export type OrderExtractionOutput = ExtractionResult & {
  /** Deterministic gap identities (`field:jobIds:severity`, sorted) computed
   * by workflow code from the LLM's gaps — the exact-match target for golden
   * fixtures, since `gaps[].reason` is free prose. */
  gapKeys: string[];
  /** ExtractionReview row id, or null when the gate is unavailable (no
   * HYPERDRIVE binding — e.g. unit tests or eval replay). */
  reviewId: string | null;
  runDurationMs: number;
  trigger: 'http' | 'cron';
};

/** Same CF-Access admission gate as the other workflows. */
export const route: WorkflowRouteHandler = async (c, next) => {
  const payload = await verifyAccess(c.req.raw, c.env as Env);
  if (!payload) return c.json({ error: 'unauthorized' }, 401);
  return next();
};

/** Extracted (like buildPeriodicSummaryConfig) so eval-run can rebind BOTH
 * sandbox and tools to the isolated seeded replay workspace. */
export function buildOrderExtractionConfig(env: Env, workspace: Workspace) {
  return {
    name: 'order-extraction',
    description: 'Extracts a print-shop RFQ (email + PDF) into a structured, cited proposal.',
    model: 'anthropic/claude-sonnet-4-6',
    sandbox: getShellSandbox({ workspace, loader: env.LOADER }),
    tools: [
      ...Object.values(basicTools(workspace)),
      webFetchTool({ apiKey: env.ANTHROPIC_API_KEY }),
    ],
  };
}

const orderExtractionAgent = createAgent<OrderExtractionInput, Env>(({ env }) =>
  buildOrderExtractionConfig(env, getDefaultWorkspace()),
);

/** Exported for tests. The prompt pins the conventions the golden fixtures
 * assume: email-wins, confidence quantization, citation locator formats. */
export const ORDER_EXTRACTION_PROMPT = `You are extracting a print order for quoting.

The workspace contains:
- /order-email.md — the client's email. Where it conflicts with the order
  form, THE EMAIL WINS (it is newer).
- /order.pdf — the formal order form (binary; do not read it directly).
- /order.extracted.txt — deterministic text extraction of order.pdf. Use
  this for the form's contents, but CITE order.pdf for anything derived
  from it.
- /stock-list.md — the shop's paper & finish reference sheet.

Read the documents, then finish with a typed result containing every job on
the order form. Rules:
- Fields per job: format, paper, colorMode, finish, quantity (quantity is a
  number; the rest are strings, copied verbatim from the source).
- Every field needs confidence and a citation. Confidence quantization:
  1.0 = verbatim from one source; 0.9 = email correction overriding the
  form; 0.7 = derived by combining documents. NEVER guess a value — when a
  field cannot be sourced from any document, record it as a gap and set the
  field to value "", confidence 0, citation "inferred".
- Citation formats: PDF rows → { doc: "order.pdf", locator: "row J<N>",
  quote: "<verbatim cell text>" }; markdown → { doc: "<file>", locator:
  "line containing \\"<anchor>\\"", quote: "<verbatim fragment>" }. A value
  resolved via a second document cites the RESOLVING document.
- gaps: MISSING INFORMATION only, with jobIds, severity, and a reason
  phrased as "why we need this to quote". Gap discipline:
  - A catalog or production-rule VIOLATION is NOT a gap — separate
    validation code checks those. Gaps are strictly absent information.
  - Missing artwork / print-ready files / dimensions or bleed → field
    "artwork".
  - severity "blocking" = production cannot proceed without it (e.g. final
    artwork). severity "important" = quoting accuracy degrades but a
    provisional quote with a stated assumption is possible (e.g. an
    unspecified paper stock).
- quotable: false when any blocking gap exists.
- summary: one or two sentences for the account manager.
Do not invent stock availability or prices.`;

export async function run(
  ctx: FlueContext<OrderExtractionInput, Env>,
  /** Test seam: inject a workspace; production uses getDefaultWorkspace(). */
  deps?: { workspace?: Workspace },
): Promise<OrderExtractionOutput> {
  const startedAt = Date.now();
  const otel = resolveOtelConfig({ ...ctx.env, OTEL_SERVICE_NAME: ctx.env?.OTEL_SERVICE_NAME ?? 'agent-1' });
  const input: OrderExtractionInput = ctx.payload ?? { trigger: 'http' };
  const trigger: 'http' | 'cron' = input.trigger === 'cron' ? 'cron' : 'http';
  const workspace = deps?.workspace ?? getDefaultWorkspace();

  ctx.log.info('order_extraction.start', { runId: ctx.id, trigger });

  try {
    // -- Pre-step 1: seed world-state (R2 → committed fixtures fallback).
    //    Existence-gated on the email doc: a replayed episode arrives with
    //    its frozen files already in the workspace and must keep them.
    if (!(await workspace.exists('/order-email.md'))) {
      let seeded = 0;
      if (ctx.env?.BUCKET) {
        try {
          seeded = await hydrateFromBucket(workspace, ctx.env.BUCKET, { prefix: SEED_PREFIX });
        } catch (err) {
          ctx.log.info('order_extraction.hydrate_skipped', {
            runId: ctx.id,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (seeded === 0) {
        // Committed demo fixtures — a fresh clone works with zero infra.
        await workspace.writeFile('/order-email.md', orderEmail);
        await workspace.writeFile('/stock-list.md', stockList);
        await workspace.writeFileBytes(
          '/order.pdf',
          Uint8Array.from(atob(ORDER_PDF_BASE64), (ch) => ch.charCodeAt(0)),
        );
        ctx.log.info('order_extraction.seeded_fixtures', { runId: ctx.id });
      } else {
        ctx.log.info('order_extraction.hydrated', { runId: ctx.id, prefix: SEED_PREFIX, seeded });
      }
    }
    if (!(await workspace.exists('/catalog.json'))) {
      await workspace.writeFile('/catalog.json', JSON.stringify(catalogJson, null, 2));
    }

    // -- Pre-step 2: deterministic PDF parse (skip when replay froze it).
    if (!(await workspace.exists('/order.extracted.txt'))) {
      const pdfBytes = await workspace.readFileBytes('/order.pdf');
      if (pdfBytes) {
        await workspace.writeFile('/order.extracted.txt', await extractPdfText(pdfBytes));
      } else {
        ctx.log.info('order_extraction.pdf_missing', { runId: ctx.id });
      }
    }

    // -- Agent: the real loop, typed result as the contract.
    const harness = await ctx.init(orderExtractionAgent);
    const session = await harness.session();
    const reply = await session.prompt(ORDER_EXTRACTION_PROMPT, { result: AgentExtractionSchema });
    const extraction = reply.data;

    // -- Deterministic validator: workflow code, not the LLM.
    const warnings = validateJobs(extraction.jobs, catalogJson as Catalog);
    const result: ExtractionResult = { ...extraction, warnings };

    // -- Human review gate: park as a pending proposal. Absent HYPERDRIVE
    //    (unit tests, eval replay — the eval-run glue strips it) the gate is
    //    skipped and reviewId stays null.
    let reviewId: string | null = null;
    if (ctx.env?.HYPERDRIVE) {
      try {
        const prisma = createPrismaClient(ctx.env);
        const row = await prisma.extractionReview.create({
          data: {
            runId: ctx.id,
            sourceSessionId: ctx.id, // the archive keys workflow AgentSessions by runId
            result: result as never,
            status: 'pending',
          },
        });
        reviewId = row.id;
      } catch (err) {
        // The gate must not fail the extraction — log loudly, return null.
        ctx.log.info('order_extraction.review_write_failed', {
          runId: ctx.id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const runDurationMs = Date.now() - startedAt;
    ctx.log.info('order_extraction.complete', {
      runId: ctx.id,
      trigger,
      runDurationMs,
      jobs: extraction.jobs.length,
      gaps: extraction.gaps.length,
      warnings: warnings.length,
      quotable: extraction.quotable,
      reviewId,
    });

    if (otel.enabled) {
      const buffer = new TelemetryBuffer(otel);
      buffer.addSpan({
        name: 'workflow order-extraction',
        kind: 'SERVER',
        context: newSpanContext(true),
        startTimeMs: startedAt,
        endTimeMs: Date.now(),
        status: 'OK',
        attributes: {
          'flue.run_id': ctx.id,
          'ice_nine.workflow.trigger': trigger,
          'gen_ai.agent.name': 'order-extraction',
          'ice_nine.prompt_version': promptVersion('order-extraction'),
        },
      });
      await buffer.flush();
    }

    return { ...result, gapKeys: gapKeysOf(extraction.gaps), reviewId, runDurationMs, trigger };
  } catch (err) {
    if (otel.enabled) {
      const buffer = new TelemetryBuffer(otel);
      buffer.addSpan({
        name: 'workflow order-extraction',
        kind: 'SERVER',
        context: newSpanContext(true),
        startTimeMs: startedAt,
        endTimeMs: Date.now(),
        status: 'ERROR',
        statusMessage: err instanceof Error ? err.message : String(err),
        attributes: {
          'flue.run_id': ctx.id,
          'ice_nine.workflow.trigger': trigger,
          'gen_ai.agent.name': 'order-extraction',
          'ice_nine.prompt_version': promptVersion('order-extraction'),
        },
      });
      await buffer.flush();
    }
    throw err;
  }
}
