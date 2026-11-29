import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CodeBlock, CodeBlockCopyButton } from '@/components/ai-elements/code-block';
import { ArrowLeftIcon, CheckCircleIcon, Loader2Icon, XCircleIcon } from 'lucide-react';
import { fetchJson } from '../client';
import { toJson } from '../lib/messages';
import type { CaseTier, EvalResultRow, RunDetail as RunDetailType, RunResultsPage } from '../types';

const PAGE_SIZE = 20;

function JsonPanel({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-xs font-semibold uppercase text-muted-foreground">{label}</p>
      <div className="max-h-64 overflow-auto rounded-md">
        <CodeBlock code={toJson(value)} language="json">
          <CodeBlockCopyButton />
        </CodeBlock>
      </div>
    </div>
  );
}

function ResultCard({ result }: { result: EvalResultRow }) {
  const quality = result.scores.find((s) => s.name === 'quality');
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between text-base">
          <span className="flex items-center gap-2">
            {result.pass ? (
              <CheckCircleIcon className="size-4 text-green-600" />
            ) : (
              <XCircleIcon className="size-4 text-red-600" />
            )}
            quality {quality ? (quality.value * 100).toFixed(0) + '%' : 'n/a'}
            <Badge variant={result.pass ? 'secondary' : 'destructive'}>
              {result.pass ? 'pass' : 'fail'}
            </Badge>
          </span>
          {result.item.sourceTraceId && (
            <span
              className="font-mono text-xs font-normal text-muted-foreground"
              title="source trace id (provenance only)"
            >
              trace: {result.item.sourceTraceId.slice(0, 8)}…
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {quality?.comment && (
          <p className="text-sm italic text-muted-foreground">judge: {quality.comment}</p>
        )}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <JsonPanel label="Expected" value={result.item.expected} />
          <JsonPanel label="Output" value={result.output} />
        </div>
      </CardContent>
    </Card>
  );
}

function TierResultsSection({ runId, tier, total }: { runId: string; tier: CaseTier; total: number }) {
  const query = useInfiniteQuery({
    queryKey: ['run-results', runId, tier],
    queryFn: ({ pageParam }) =>
      fetchJson<RunResultsPage>(
        `/api/runs/${runId}/results?tier=${tier}&offset=${pageParam}&limit=${PAGE_SIZE}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    enabled: total > 0,
  });

  const results = query.data?.pages.flatMap((p) => p.results) ?? [];
  const loaded = results.length;
  const label = tier === 'golden' ? 'Golden' : 'Production';

  return (
    <section className="flex min-w-0 flex-1 flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold">
          {label}
          <span className="ml-2 text-sm font-normal text-muted-foreground">
            {total === 0 ? '0 cases' : `${loaded} of ${total}`}
          </span>
        </h3>
      </div>

      {total === 0 && (
        <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
          No {tier} cases in this run.
        </p>
      )}

      {query.isLoading && total > 0 && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2Icon className="size-4 animate-spin" /> Loading {tier}…
        </p>
      )}

      {query.error != null && (
        <p className="text-sm text-destructive">Failed to load {tier}: {String(query.error)}</p>
      )}

      <div className="flex flex-col gap-3">
        {results.map((result) => (
          <ResultCard key={result.id} result={result} />
        ))}
      </div>

      {query.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? (
            <>
              <Loader2Icon className="size-4 animate-spin" /> Loading…
            </>
          ) : (
            `Load more ${tier} (${total - loaded} remaining)`
          )}
        </Button>
      )}
    </section>
  );
}

export function RunDetail({ runId, onBack }: { runId: string; onBack: () => void }) {
  const { data: run, error } = useQuery({
    queryKey: ['run', runId],
    queryFn: () => fetchJson<RunDetailType>(`/api/runs/${runId}`),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeftIcon className="size-4" /> Back to Dials
        </Button>
        <h2 className="text-lg font-semibold">Run {runId}</h2>
      </div>

      {error != null && <p className="text-destructive">Failed to load run: {String(error)}</p>}
      {!run && !error && <p className="text-muted-foreground">Loading…</p>}

      {run && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Badge variant="outline">trigger: {run.trigger}</Badge>
            <Badge variant="outline" className="font-mono">
              {run.gitRef.slice(0, 12)}
            </Badge>
            <span>started {new Date(run.startedAt).toLocaleString()}</span>
            <span>
              {run.completedAt ? `· completed ${new Date(run.completedAt).toLocaleString()}` : '· in progress'}
            </span>
            <Badge variant="secondary">golden {run.tiers.golden.total}</Badge>
            <Badge variant="secondary">production {run.tiers.production.total}</Badge>
          </div>

          {/* Two independent columns: each tier has its own fetch + load-more. */}
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
            <TierResultsSection runId={runId} tier="golden" total={run.tiers.golden.total} />
            <TierResultsSection runId={runId} tier="production" total={run.tiers.production.total} />
          </div>
        </>
      )}
    </div>
  );
}
