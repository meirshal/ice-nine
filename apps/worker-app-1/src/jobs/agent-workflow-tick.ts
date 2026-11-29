/**
 * agent-workflow-tick -- consumer-side handler that invokes a Flue workflow
 * on agent-1 via the AGENT_1 service binding.
 *
 * The scheduler enqueues these envelopes from `scheduler/src/cron-jobs/
 * agent-workflow-tick.ts`. We translate the payload into an HTTP POST against
 * agent-1's Flue mount point.
 *
 * Important: agent-1 mounts `flue()` at `/agent`, so workflow URLs are
 * `/agent/workflows/<name>` -- NOT `/workflows/<name>`, which would 404.
 */

import { z } from 'zod';
import { defineJob } from '../define-job';
import { logger } from '../logger';

export const agentWorkflowTickSchema = z.object({
  /** Flue workflow name (matches a file under agent-1's workflows/). */
  workflow: z.string().min(1),
  /** Opaque body forwarded to the workflow's HTTP entry point. */
  input: z.unknown().optional(),
  /** Diagnostic fields propagated from the scheduler (optional). */
  scheduledAt: z.number().optional(),
  cron: z.string().optional(),
});

export type AgentWorkflowTickPayload = z.infer<typeof agentWorkflowTickSchema>;

export const agentWorkflowTick = defineJob({
  type: 'agent-workflow-tick',
  schema: agentWorkflowTickSchema,
  handler: async ({ payload, env }) => {
    // Without the shared token agent-1 would 401 every attempt and the message
    // would retry into the DLQ daily. Ack and say why instead.
    if (!env.INTERNAL_TRIGGER_TOKEN) {
      logger.warn('agent-workflow-tick: INTERNAL_TRIGGER_TOKEN is not set — skipping', {
        data: { workflow: payload.workflow, cron: payload.cron },
      });
      return;
    }

    // A service binding ignores the hostname, but `flue dev` (Vite) rejects
    // unknown Host headers with a 403 — `localhost` works in both places.
    const url = `http://localhost/agent/workflows/${payload.workflow}`;
    logger.info('agent-workflow-tick: invoking agent-1', {
      data: {
        workflow: payload.workflow,
        cron: payload.cron,
        scheduledAt: payload.scheduledAt,
      },
    });

    const res = await env.AGENT_1.fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // Checked by agent-1's verifyInternalToken (@ice-nine/feedback-runtime).
        'x-internal-token': env.INTERNAL_TRIGGER_TOKEN,
      },
      body: JSON.stringify(payload.input ?? {}),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(
        `agent-1 workflow ${payload.workflow} failed: ${res.status} ${body.slice(0, 200)}`,
      );
    }

    // Flue admits workflow runs asynchronously: 202 + { runId }. The
    // fiber-backed run continues durably inside agent-1's workflow DO, so
    // this consumer's job ends at admission — it does NOT wait for the
    // workflow to finish (and isn't bounded by the queue's 15-min wall).
    // Drain the body so the underlying stream closes cleanly.
    let result: unknown = null;
    try {
      result = await res.json();
    } catch {
      result = null;
    }

    logger.info('agent-workflow-tick: accepted by agent-1', {
      data: {
        workflow: payload.workflow,
        status: res.status,
        runId:
          result && typeof result === 'object' && 'runId' in result
            ? (result as { runId?: string }).runId
            : undefined,
      },
    });
  },
});

export default agentWorkflowTick;
