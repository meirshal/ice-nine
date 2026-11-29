/**
 * SamplePipeline -- teaching example of a Cloudflare Workflow.
 *
 * Why a Workflow and not a queue job: queue-consumer invocations are
 * hard-capped at 15 minutes of wall time (as are cron triggers and DO
 * alarms). Workflow steps have UNLIMITED wall time for I/O-bound waits,
 * durable per-step retries with backoff, and instances survive evictions
 * and redeploys -- completed steps are never re-run. See docs/workflows.md
 * for the full limits table and decision guide.
 *
 * The queue remains the thin trigger layer: the `sample-pipeline` job in
 * `../jobs/sample-pipeline.ts` is a one-line shim that creates an instance
 * of this Workflow. Never do long work in a queue consumer.
 *
 * This example is deliberately KV-only (worker-app-1 has KV bound) and
 * miniature -- three steps plus a durable failure-marking step -- but every
 * step embodies a rule that was live-caught in a production migration of
 * this pattern (a multi-stage media pipeline that walled at exactly 900s).
 * Each rule is called out inline where it is embodied.
 */

import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
} from 'cloudflare:workers';
import type { Env } from '../env';

export interface SamplePipelineParams {
  /** Caller-chosen id -- the pipeline is idempotent per jobId. */
  jobId: string;
  /** Optional URL for the simulated long I/O step (defaults to example.com). */
  sourceUrl?: string;
}

/** KV record the pipeline advances through its stages. */
export interface SamplePipelineRecord {
  jobId: string;
  status: 'created' | 'fetched' | 'done' | 'failed';
  createdAt: string;
  updatedAt: string;
  bytes?: number;
  failedStep?: string;
}

export type SamplePipelineResult =
  | { jobId: string; bytes: number }
  | { skipped: 'already-done' | 'lost-race' };

const recordKey = (jobId: string) => `sample-pipeline:${jobId}`;

async function readRecord(env: Env, jobId: string): Promise<SamplePipelineRecord | null> {
  const raw = await env.KV.get(recordKey(jobId));
  return raw ? (JSON.parse(raw) as SamplePipelineRecord) : null;
}

async function writeRecord(env: Env, record: SamplePipelineRecord): Promise<void> {
  await env.KV.put(recordKey(record.jobId), JSON.stringify({ ...record, updatedAt: new Date().toISOString() }));
}

/**
 * Per-attempt timeout is generous (the whole point of Workflows is that slow
 * I/O must not kill the run); retries mirror the queue-era semantics
 * (max_retries: 3, exponential backoff).
 */
const STEP_CONFIG: WorkflowStepConfig = {
  retries: { limit: 3, delay: '30 seconds', backoff: 'exponential' },
  timeout: '60 minutes',
};

/** The FAILED write is tiny but must land -- retry it harder, time out fast. */
const MARK_FAILED_CONFIG: WorkflowStepConfig = {
  retries: { limit: 5, delay: '10 seconds', backoff: 'exponential' },
  timeout: '2 minutes',
};

export class SamplePipeline extends WorkflowEntrypoint<Env, SamplePipelineParams> {
  override async run(
    event: WorkflowEvent<SamplePipelineParams>,
    step: WorkflowStep,
  ): Promise<SamplePipelineResult> {
    const { jobId, sourceUrl } = event.payload;
    let current = 'create-record';

    try {
      // RULE: split failure-prone work into separate steps. `create-record`
      // is ONLY the durable checkpoint (row/record create + idempotency
      // check); the failure-prone I/O lives in the next step. If both were
      // one step, a download failure would retry from the top, re-enter the
      // idempotency check, see its OWN half-finished record, and silently
      // skip -- a stuck-forever bug.
      const created = await step.do('create-record', STEP_CONFIG, async () => {
        const existing = await readRecord(this.env, jobId);
        // RULE: idempotency checks must be state-aware. Distinguish
        // "already fully processed -> skip" from "still at my stage ->
        // resume". A boolean exists-check can't tell the difference.
        if (existing) {
          if (existing.status === 'done') return null; // fully processed -> skip
          return jobId; // 'created' / 'fetched' / 'failed' -> resume from here
        }
        const now = new Date().toISOString();
        await writeRecord(this.env, { jobId, status: 'created', createdAt: now, updatedAt: now });
        return jobId;
      });

      // RULE: a 'skipped' result must SHORT-CIRCUIT the instance. The
      // Workflow is the hand-off now -- "skip" must not fall through to
      // later (possibly gateless) steps and redo finished work.
      if (created === null) return { skipped: 'already-done' };

      current = 'long-io';
      const fetched = await step.do('long-io', STEP_CONFIG, async () => {
        const record = await readRecord(this.env, jobId);
        // RULE: advances must be conditional writes. With a DB this is
        // `updateMany({ where: { id, status: <owned states> } })` and
        // 0 rows updated = another instance won the race. KV has no
        // conditional write, so we emulate it with a status gate: only a
        // record still in OUR stage ('created') may be advanced; a record
        // at 'fetched' means a prior attempt of this instance already did
        // the work (resume); anything else means another instance advanced
        // past us -> clean stop, never regress a status.
        if (!record) return { outcome: 'lost-race' as const };
        if (record.status === 'fetched') return { outcome: 'resumed' as const, bytes: record.bytes ?? 0 };
        if (record.status !== 'created') return { outcome: 'lost-race' as const };

        // Simulated long I/O -- in the real pattern this is the hours-long
        // download/transcription/LLM call that blew the 15-minute queue
        // wall. Workflow steps wait as long as the I/O takes.
        const res = await fetch(sourceUrl ?? 'https://example.com/', { method: 'GET' });
        if (!res.ok) throw new Error(`long-io: fetch failed with ${res.status}`);
        const body = await res.text();

        // RULE: step return values must be serializable and small (<=1MiB).
        // Return the byte COUNT, never the body itself. (Related: fan-out
        // inside a step must be concurrency-capped and stop pulling new
        // work after the first failure -- a step retry re-runs the whole
        // fan-out, and billed API calls add up.)
        await writeRecord(this.env, { ...record, status: 'fetched', bytes: body.length });
        return { outcome: 'advanced' as const, bytes: body.length };
      });

      // Lost-race short-circuit: the leader instance drives the rest.
      if (fetched.outcome === 'lost-race') return { skipped: 'lost-race' };

      current = 'finalize';
      await step.do('finalize', STEP_CONFIG, async () => {
        const record = await readRecord(this.env, jobId);
        if (!record) throw new Error('finalize: record vanished');
        await writeRecord(this.env, { ...record, status: 'done' });
      });

      return { jobId, bytes: fetched.bytes ?? 0 };
    } catch (error) {
      // RULE: failure marking runs as its OWN durable step (a throwing
      // write under retries), not a best-effort call in the catch --
      // otherwise a transient KV/DB error strands the record in an active
      // status with an errored instance, and nothing ever retries it.
      const failedAt = current;
      try {
        await step.do('mark-failed', MARK_FAILED_CONFIG, async () => {
          const record = await readRecord(this.env, jobId);
          if (!record || record.status === 'done') return; // never regress
          await writeRecord(this.env, { ...record, status: 'failed', failedStep: failedAt });
        });
      } catch {
        // Marking exhausted its own retries -- the original pipeline error
        // is the one worth surfacing.
      }
      throw error;
    }
  }
}
