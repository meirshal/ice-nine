/** Pure aggregation: EvalRuns (with joined results/items/scores) → dashboard shape. */
interface RunLike {
  id: string;
  startedAt: Date;
  results: Array<{
    pass: boolean;
    tokensIn: number;
    tokensOut: number;
    item: { dataset: { agentName: string; tier?: string } };
    scores: Array<{ name: string; value: number }>;
  }>;
}

export interface TierStats {
  meanQuality: number;
  passRate: number;
  tokensTotal: number;
  cases: number;
}

interface AgentRunStats {
  evalRunId: string;
  startedAt: Date;
  meanQuality: number;
  passRate: number;
  tokensTotal: number;
  cases: number;
  /** Per-tier slice of this run for the agent (null when no cases of that tier). */
  golden: TierStats | null;
  production: TierStats | null;
}

export interface Report {
  agents: Array<{ agentName: string; latestRun: AgentRunStats; previousRun: AgentRunStats | null; delta: number | null }>;
}

function tierStats(
  rs: RunLike['results'],
): TierStats | null {
  if (rs.length === 0) return null;
  const qualities = rs.map((r) => r.scores.find((s) => s.name === 'quality')?.value ?? 0);
  return {
    meanQuality: qualities.reduce((a, b) => a + b, 0) / rs.length,
    passRate: rs.filter((r) => r.pass).length / rs.length,
    tokensTotal: rs.reduce((a, r) => a + r.tokensIn + r.tokensOut, 0),
    cases: rs.length,
  };
}

function statsFor(run: RunLike, agentName: string): AgentRunStats | null {
  const rs = run.results.filter((r) => r.item.dataset.agentName === agentName);
  if (rs.length === 0) return null;
  const overall = tierStats(rs)!;
  const golden = tierStats(rs.filter((r) => r.item.dataset.tier === 'golden'));
  const production = tierStats(rs.filter((r) => r.item.dataset.tier === 'production'));
  return {
    evalRunId: run.id,
    startedAt: run.startedAt,
    meanQuality: overall.meanQuality,
    passRate: overall.passRate,
    tokensTotal: overall.tokensTotal,
    cases: overall.cases,
    golden,
    production,
  };
}

/** `runs` must be sorted newest-first. */
export function buildReport(runs: RunLike[]): Report {
  const agentNames = [...new Set(runs.flatMap((r) => r.results.map((x) => x.item.dataset.agentName)))];
  return {
    agents: agentNames.map((agentName) => {
      const series = runs.map((r) => statsFor(r, agentName)).filter((s): s is AgentRunStats => s !== null);
      const [latestRun, previousRun = null] = series;
      return {
        agentName,
        latestRun: latestRun as AgentRunStats,
        previousRun,
        delta: previousRun ? (latestRun as AgentRunStats).meanQuality - previousRun.meanQuality : null,
      };
    }),
  };
}
