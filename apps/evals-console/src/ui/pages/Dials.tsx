import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { TrendingDownIcon, TrendingUpIcon } from 'lucide-react';
import { fetchJson } from '../client';
import type { Report, TierStats } from '../types';

function DeltaBadge({ delta }: { delta: number | null }) {
  if (delta === null) return <span className="text-xs text-muted-foreground">no prior run</span>;
  const positive = delta >= 0;
  return (
    <Badge variant="secondary" className={positive ? 'text-green-600' : 'text-red-600'}>
      {positive ? <TrendingUpIcon className="size-3" /> : <TrendingDownIcon className="size-3" />}
      {positive ? '+' : ''}
      {(delta * 100).toFixed(1)}%
    </Badge>
  );
}

function TierRow({ label, stats }: { label: string; stats: TierStats | null }) {
  if (!stats) {
    return (
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>{label}</span>
        <span>—</span>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground">
        {label}{' '}
        <span className="text-xs">({stats.cases})</span>
      </span>
      <span className="font-medium">
        {(stats.meanQuality * 100).toFixed(0)}%
        <span className="ml-2 text-xs font-normal text-muted-foreground">
          pass {(stats.passRate * 100).toFixed(0)}%
        </span>
      </span>
    </div>
  );
}

export function Dials({ onOpenRun }: { onOpenRun: (runId: string) => void }) {
  const { data: report, error } = useQuery({
    queryKey: ['report'],
    queryFn: () => fetchJson<Report>('/api/report'),
  });

  if (error) return <p className="text-destructive">Failed to load report: {String(error)}</p>;
  if (!report) return <p className="text-muted-foreground">Loading…</p>;
  if (report.agents.length === 0) return <p className="text-muted-foreground">No completed eval runs yet.</p>;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {report.agents.map((agent) => (
        <Card key={agent.agentName}>
          <CardHeader>
            <CardTitle>{agent.agentName}</CardTitle>
            <CardDescription>
              {agent.latestRun.cases} cases · {new Date(agent.latestRun.startedAt).toLocaleString()}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-semibold">{(agent.latestRun.meanQuality * 100).toFixed(0)}%</span>
              <DeltaBadge delta={agent.delta} />
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <dt>Pass rate</dt>
              <dd className="text-right">{(agent.latestRun.passRate * 100).toFixed(0)}%</dd>
              <dt>Tokens</dt>
              <dd className="text-right">{agent.latestRun.tokensTotal.toLocaleString()}</dd>
            </dl>
            <div className="flex flex-col gap-1 border-t pt-2">
              <TierRow label="Golden" stats={agent.latestRun.golden} />
              <TierRow label="Production" stats={agent.latestRun.production} />
            </div>
          </CardContent>
          <CardFooter>
            <Button variant="outline" size="sm" onClick={() => onOpenRun(agent.latestRun.evalRunId)}>
              View run
            </Button>
          </CardFooter>
        </Card>
      ))}
    </div>
  );
}
