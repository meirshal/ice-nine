/**
 * /review — the human review gate for order-extraction runs.
 *
 * The workflow's output is a PROPOSAL, not truth, until someone approves it
 * here. List mode shows pending ExtractionReviews; detail mode
 * (`/review?id=<uuid>`) renders the review card: per-job fields with
 * confidence + citation, gaps, validator warnings, per-field inline Edit
 * (operator's value wins), and a page-level Approve that requires explicit
 * acknowledgment while unedited low-confidence fields remain. Corrections
 * are recorded server-side as feedback-loop Score annotations (see api-app-1
 * `/reviews/:id/resolve`) — labeled data as a side effect of normal work.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useRevalidator,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from 'react-router';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
} from '@ice-nine/design-system';
import { requireAccess } from '../lib/auth.server';
import { apiFetch } from '../lib/api.server';
import {
  confidenceTone,
  formatUtc,
  lowConfidenceFields,
  type ReviewResultShape,
} from '../lib/review-helpers';
import { eventFeed, runOutcome, type FeedItem, type RunEvent } from '../lib/run-progress';
import {
  Loader,
  Task,
  TaskContent,
  TaskItem,
  TaskStatusIcon,
  TaskTrigger,
} from '../components/ai-elements/task';
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from '../components/ai-elements/reasoning';

interface ReviewListEntry {
  id: string;
  runId: string;
  status: string;
  createdAt: string;
  summary: string;
  quotable: boolean;
  jobCount: number;
  gapCount: number;
  warningCount: number;
}

interface ReviewRow {
  id: string;
  runId: string;
  status: 'pending' | 'approved';
  result: ReviewResultShape;
  corrections: Array<{ jobId: string; field: string; value: string | number }> | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
}

type LoaderData =
  | { mode: 'list'; reviews: ReviewListEntry[]; loadError?: string }
  | { mode: 'detail'; review: ReviewRow };

export async function loader({ request, context }: LoaderFunctionArgs): Promise<LoaderData> {
  const env = context.cloudflare.env;
  await requireAccess(request, env);
  const id = new URL(request.url).searchParams.get('id');
  if (id) {
    // Same Neon cold-start retry as the list branch — without it, the
    // post-approve revalidation can flake this loader and replace the page
    // (including the success banner) with the error boundary.
    let res = await apiFetch(request, env, `/reviews/${id}`);
    if (!res.ok && res.status !== 404) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      res = await apiFetch(request, env, `/reviews/${id}`);
    }
    if (!res.ok) throw new Response('review not found', { status: res.status });
    return { mode: 'detail', review: (await res.json()) as ReviewRow };
  }
  // Two live-caught failure modes shaped this (order-extraction preview verification):
  //   1. An upstream error once crashed opaquely on `reviews.map` — always
  //      inspect res.ok and carry the real status/body forward.
  //   2. Neon cold-start after compute suspend makes the FIRST query through
  //      api-app-1's cached pg pool fail intermittently — retry once, and on
  //      persistent failure DEGRADE to an inline error instead of throwing:
  //      a thrown loader Response during the trigger panel's completion
  //      revalidation replaces the whole page (progress included) with the
  //      error boundary.
  let res = await apiFetch(request, env, '/reviews?status=pending');
  if (!res.ok) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    res = await apiFetch(request, env, '/reviews?status=pending');
  }
  if (!res.ok) {
    return {
      mode: 'list',
      reviews: [],
      loadError: `reviews api failed (${res.status}): ${(await res.text()).slice(0, 300)}`,
    };
  }
  const body = (await res.json()) as { reviews: ReviewListEntry[] };
  return { mode: 'list', reviews: body.reviews };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = context.cloudflare.env;
  await requireAccess(request, env);
  const form = await request.formData();
  const id = String(form.get('reviewId'));
  const corrections = JSON.parse(String(form.get('corrections') ?? '[]')) as Array<{
    jobId: string;
    field: string;
    value: string | number;
  }>;
  const acknowledgeLowConfidence = form.get('acknowledgeLowConfidence') === 'true';
  const res = await apiFetch(request, env, `/reviews/${id}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ corrections, acknowledgeLowConfidence }),
    headers: { 'content-type': 'application/json' },
  });
  const body = (await res.json()) as { scoreId?: string | null; error?: string };
  return { ok: res.ok, status: res.status, scoreId: body.scoreId ?? null, error: body.error };
}

const FIELD_ORDER = ['format', 'paper', 'colorMode', 'finish', 'quantity'] as const;

const TONE_STYLES: Record<ReturnType<typeof confidenceTone>, string> = {
  high: 'bg-green-100 text-green-800',
  medium: 'bg-amber-100 text-amber-800',
  low: 'bg-red-100 text-red-800 ring-1 ring-red-400',
};

export default function Review() {
  const data = useLoaderData<LoaderData>();
  if (data.mode === 'list') return <ReviewList reviews={data.reviews} loadError={data.loadError} />;
  return <ReviewDetail review={data.review} />;
}

/** Client-side state machine for one triggered run. */
interface RunProgress {
  runId: string;
  status: 'running' | 'completed' | 'error';
  feed: FeedItem[];
  startedAtMs: number;
  durationMs?: number;
  summary?: string;
  quotable?: boolean;
  reviewId?: string | null;
  error?: string;
}

const POLL_INTERVAL_MS = 2500;

/**
 * "Run extraction" trigger + live progress. POSTs
 * /workflows/order-extraction (same-origin — the CF Access cookie rides
 * along, and web-app-1 proxies to agent-1), then polls the Flue run record
 * + event stream and renders them AI Elements Task-style. On completion the
 * pending-reviews list revalidates so the new review card appears.
 */
function RunExtractionPanel() {
  const [run, setRun] = useState<RunProgress | null>(null);
  const [triggering, setTriggering] = useState(false);
  const revalidator = useRevalidator();
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = () => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };
  useEffect(() => stopPolling, []);

  const trigger = async () => {
    setTriggering(true);
    setRun(null);
    stopPolling();
    try {
      const res = await fetch('/workflows/order-extraction', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trigger: 'http' }),
      });
      const body = (await res.json()) as { runId?: string; error?: string };
      if (!res.ok || !body.runId) {
        setRun({
          runId: '',
          status: 'error',
          feed: [],
          startedAtMs: Date.now(),
          error: body.error ?? `trigger failed (${res.status})`,
        });
        return;
      }
      const runId = body.runId;
      setRun({ runId, status: 'running', feed: [], startedAtMs: Date.now() });

      let finished = false;
      const poll = async () => {
        try {
          const enc = encodeURIComponent(runId);
          const [recRes, evRes] = await Promise.all([
            fetch(`/agent/runs/${enc}`),
            fetch(`/agent/runs/${enc}/events`),
          ]);
          const rec = (await recRes.json()) as {
            status?: string;
            isError?: boolean;
            durationMs?: number;
            error?: unknown;
            result?: { summary?: string; quotable?: boolean; reviewId?: string | null };
          };
          const evBody = (await evRes.json()) as RunEvent[] | { events?: RunEvent[] };
          const events = Array.isArray(evBody) ? evBody : (evBody.events ?? []);
          const feed = eventFeed(events);
          const outcome = runOutcome(rec);
          if (outcome === 'completed') {
            finished = true;
            stopPolling();
            setRun((prev) => prev && {
              ...prev,
              status: 'completed',
              feed,
              durationMs: rec.durationMs,
              summary: rec.result?.summary,
              quotable: rec.result?.quotable,
              reviewId: rec.result?.reviewId ?? null,
            });
            revalidator.revalidate();
          } else if (outcome === 'error') {
            finished = true;
            stopPolling();
            setRun((prev) => prev && {
              ...prev,
              status: 'error',
              feed,
              error: typeof rec.error === 'string' ? rec.error : 'run errored',
            });
          } else {
            setRun((prev) => prev && { ...prev, feed });
          }
        } catch {
          // transient poll failure — keep polling
        }
      };
      await poll();
      // A run that was already terminal on the FIRST poll must not get an
      // interval at all (fresh-eyes Q1): stopPolling() ran before the
      // interval existed, so installing one re-executes the completion
      // branch and double-revalidates on the next tick.
      if (!finished) {
        pollRef.current = setInterval(poll, POLL_INTERVAL_MS);
      }
    } finally {
      setTriggering(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <Button onClick={trigger} disabled={triggering || run?.status === 'running'}>
          {run?.status === 'running' ? (
            <span className="flex items-center gap-2">
              <Loader className="text-white" /> Extracting…
            </span>
          ) : (
            'Run extraction'
          )}
        </Button>
        <span className="text-xs text-gray-500">
          Runs the order-extraction workflow on the fixture RFQ and parks the result below for
          review.
        </span>
      </div>

      {run && (
        <Task>
          <TaskTrigger>
            <TaskStatusIcon status={run.status} />
            <span>
              Order extraction{' '}
              {run.status === 'running'
                ? '— running'
                : run.status === 'completed'
                  ? `— completed in ${((run.durationMs ?? 0) / 1000).toFixed(0)}s`
                  : '— failed'}
            </span>
            <span className="ml-auto font-mono text-[10px] text-gray-400">
              {run.runId.slice(-12)}
            </span>
          </TaskTrigger>
          <TaskContent>
            {run.feed.length === 0 && (
              <TaskItem>
                <Loader /> waiting for first events…
              </TaskItem>
            )}
            {run.feed.map((item) =>
              item.kind === 'thinking' ? (
                // Thinking tokens: collapsed by default, expandable — AI
                // Elements' Reasoning disclosure pattern.
                <TaskItem key={item.key}>
                  <Reasoning>
                    <ReasoningTrigger streaming={run.status === 'running' && item === run.feed[run.feed.length - 1]} />
                    <ReasoningContent>
                      {item.detail || 'No thinking tokens captured for this segment.'}
                    </ReasoningContent>
                  </Reasoning>
                </TaskItem>
              ) : (
                <TaskItem key={item.key}>
                  <span
                    className={
                      item.kind === 'tool'
                        ? 'rounded bg-blue-50 px-1 font-mono text-[11px] text-blue-800'
                        : item.kind === 'turn'
                          ? 'text-gray-400'
                          : 'text-gray-700'
                    }
                  >
                    {item.label}
                  </span>
                </TaskItem>
              ),
            )}
            {run.status === 'error' && (
              <TaskItem>
                <span className="text-red-700">{run.error}</span>
              </TaskItem>
            )}
            {run.status === 'completed' && (
              <div className="mt-2 space-y-1 border-t border-neutral-100 pt-2 text-xs">
                {run.summary && <p className="text-gray-700">{run.summary}</p>}
                <p className="flex items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 ${run.quotable ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}
                  >
                    {run.quotable ? 'quotable' : 'not quotable'}
                  </span>
                  {run.reviewId ? (
                    <Link className="text-blue-600 underline" to={`/review?id=${run.reviewId}`}>
                      Open review →
                    </Link>
                  ) : (
                    <span className="text-gray-400">no review row (gate unavailable)</span>
                  )}
                </p>
              </div>
            )}
          </TaskContent>
        </Task>
      )}
    </div>
  );
}

function ReviewList({ reviews, loadError }: { reviews: ReviewListEntry[]; loadError?: string }) {
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-8">
      <h1 className="text-2xl font-bold">Pending extraction reviews</h1>
      <p className="text-sm text-gray-500">
        Agent output is a proposal until a person approves it. Pick a review to inspect
        confidence, citations, gaps and rule warnings.
      </p>
      <RunExtractionPanel />
      {loadError && (
        <div className="rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
          Couldn't load the pending list right now ({loadError}) — the database may be waking up.
          Reload to retry.
        </div>
      )}
      {reviews.length === 0 && (
        <Card>
          <CardContent className="p-6 text-sm text-gray-500">
            Nothing pending. Trigger one with{' '}
            <code className="rounded bg-gray-100 px-1">POST /workflows/order-extraction</code>.
          </CardContent>
        </Card>
      )}
      {reviews.map((r) => (
        <Card key={r.id}>
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-base">
              <Link className="text-blue-600 underline" to={`/review?id=${r.id}`}>
                Order extraction — run {r.runId.slice(0, 18)}…
              </Link>
              <span
                className={`rounded px-2 py-0.5 text-xs ${r.quotable ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}
              >
                {r.quotable ? 'quotable' : 'not quotable'}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p>{r.summary}</p>
            <p className="text-xs text-gray-500">
              {r.jobCount} jobs · {r.gapCount} gaps · {r.warningCount} warnings ·{' '}
              {formatUtc(r.createdAt)}
            </p>
          </CardContent>
        </Card>
      ))}
    </main>
  );
}

function ReviewDetail({ review }: { review: ReviewRow }) {
  const actionData = useActionData<typeof action>();
  const readOnly = review.status === 'approved' || actionData?.ok === true;
  const result = review.result;

  const [corrections, setCorrections] = useState<
    Array<{ jobId: string; field: string; value: string | number }>
  >([]);
  const [editing, setEditing] = useState<{ jobId: string; field: string } | null>(null);
  const [expanded, setExpanded] = useState<{ jobId: string; field: string } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);

  const correctionFor = (jobId: string, field: string) =>
    corrections.find((c) => c.jobId === jobId && c.field === field);

  const unresolvedLowConfidence = useMemo(
    () =>
      lowConfidenceFields(result).filter(
        (lc) => !corrections.some((c) => c.jobId === lc.jobId && c.field === lc.field),
      ),
    [result, corrections],
  );
  const needsAck = unresolvedLowConfidence.length > 0;

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-8">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Extraction review</h1>
        <Link className="text-sm text-blue-600 underline" to="/review">
          ← all reviews
        </Link>
      </div>

      {actionData?.ok === true && (
        <div className="rounded border border-green-300 bg-green-50 p-4 text-sm text-green-800">
          Approved ✓{actionData.scoreId ? ' — correction recorded as labeled data.' : '.'}
        </div>
      )}
      {actionData && actionData.ok === false && (
        <div className="rounded border border-red-300 bg-red-50 p-4 text-sm text-red-800">
          Resolve failed ({actionData.status}): {actionData.error ?? 'unknown error'}
        </div>
      )}
      {review.status === 'approved' && !actionData && (
        <div className="rounded border border-gray-300 bg-gray-50 p-4 text-sm text-gray-600">
          Approved by {review.decidedBy}{' '}
          {review.decidedAt ? `on ${formatUtc(review.decidedAt)}` : ''} — read
          only.
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between text-base">
            <span>{result.summary}</span>
            <span
              className={`rounded px-2 py-0.5 text-xs ${result.quotable ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}
            >
              {result.quotable ? 'quotable' : 'not quotable'}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase text-gray-500">
                  <th className="py-2 pr-4">Job</th>
                  {FIELD_ORDER.map((f) => (
                    <th key={f} className="py-2 pr-4">
                      {f}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.jobs.map((job) => (
                  <tr key={job.id} className="border-b align-top">
                    <td className="py-2 pr-4 font-mono font-semibold">{job.id}</td>
                    {FIELD_ORDER.map((fieldName) => {
                      const field = job.fields[fieldName];
                      if (!field) return <td key={fieldName} className="py-2 pr-4">—</td>;
                      const edit = correctionFor(job.id, fieldName);
                      const isEditing =
                        editing?.jobId === job.id && editing?.field === fieldName;
                      const isExpanded =
                        expanded?.jobId === job.id && expanded?.field === fieldName;
                      const tone = confidenceTone(field.confidence);
                      return (
                        <td key={fieldName} className="py-2 pr-4">
                          {isEditing ? (
                            <FieldEditor
                              initial={String(edit?.value ?? field.value)}
                              onCancel={() => setEditing(null)}
                              onSave={(raw) => {
                                const value =
                                  typeof field.value === 'number' && raw.trim() !== '' && !Number.isNaN(Number(raw))
                                    ? Number(raw)
                                    : raw;
                                setCorrections((prev) => [
                                  ...prev.filter(
                                    (c) => !(c.jobId === job.id && c.field === fieldName),
                                  ),
                                  { jobId: job.id, field: fieldName, value },
                                ]);
                                setEditing(null);
                              }}
                            />
                          ) : (
                            <div className="space-y-1">
                              <button
                                type="button"
                                className="text-left"
                                title="show confidence + citation"
                                onClick={() =>
                                  setExpanded(isExpanded ? null : { jobId: job.id, field: fieldName })
                                }
                              >
                                <span className={edit ? 'font-semibold' : ''}>
                                  {String(edit ? edit.value : field.value) || (
                                    <em className="text-gray-400">empty</em>
                                  )}
                                </span>{' '}
                                {edit ? (
                                  <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] text-blue-800">
                                    edited
                                  </span>
                                ) : (
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] ${TONE_STYLES[tone]}`}
                                  >
                                    {field.confidence.toFixed(1)}
                                  </span>
                                )}
                              </button>
                              {isExpanded && (
                                <div className="rounded border bg-gray-50 p-2 text-xs text-gray-600">
                                  <p>confidence: {field.confidence}</p>
                                  {field.citation === 'inferred' ? (
                                    <p>citation: inferred</p>
                                  ) : (
                                    <p>
                                      {field.citation.doc} · {field.citation.locator} · “
                                      {field.citation.quote}”
                                    </p>
                                  )}
                                </div>
                              )}
                              {!readOnly && !edit && (
                                <button
                                  type="button"
                                  className="text-xs text-blue-600 underline"
                                  onClick={() => setEditing({ jobId: job.id, field: fieldName })}
                                >
                                  edit
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {result.gaps.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Gaps — missing before we can quote</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {result.gaps.map((gap, i) => (
              <div key={i} className="flex items-start gap-2">
                <span
                  className={`mt-0.5 rounded px-2 py-0.5 text-xs ${gap.severity === 'blocking' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'}`}
                >
                  {gap.severity}
                </span>
                <p>
                  <span className="font-semibold">{gap.field}</span>{' '}
                  <span className="text-gray-500">({gap.jobIds.join(', ')})</span> — {gap.reason}
                </p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {result.warnings.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Catalog rule warnings (deterministic)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {result.warnings.map((w, i) => (
              <p key={i}>
                <span className="font-mono text-xs">{w.jobId}</span>{' '}
                <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs">{w.rule}</span>{' '}
                {w.detail}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {!readOnly && (
        <Form method="post" className="space-y-3">
          <input type="hidden" name="reviewId" value={review.id} />
          <input type="hidden" name="corrections" value={JSON.stringify(corrections)} />
          <input type="hidden" name="acknowledgeLowConfidence" value={String(acknowledged)} />
          {needsAck && (
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
              />
              I've reviewed the {unresolvedLowConfidence.length} low-confidence field
              {unresolvedLowConfidence.length === 1 ? '' : 's'} left unedited.
            </label>
          )}
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={needsAck && !acknowledged}>
              Approve{corrections.length > 0 ? ` with ${corrections.length} correction${corrections.length === 1 ? '' : 's'}` : ''}
            </Button>
            {corrections.length > 0 && (
              <button
                type="button"
                className="text-sm text-gray-500 underline"
                onClick={() => setCorrections([])}
              >
                discard edits
              </button>
            )}
          </div>
        </Form>
      )}
    </main>
  );
}

function FieldEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div className="flex items-center gap-1">
      <Input
        autoFocus
        className="h-7 w-32 text-xs"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onSave(value);
          if (e.key === 'Escape') onCancel();
        }}
      />
      <button type="button" className="text-xs text-blue-600 underline" onClick={() => onSave(value)}>
        save
      </button>
      <button type="button" className="text-xs text-gray-500 underline" onClick={onCancel}>
        cancel
      </button>
    </div>
  );
}
