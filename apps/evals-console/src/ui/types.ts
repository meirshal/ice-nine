export interface TierStats {
  meanQuality: number;
  passRate: number;
  tokensTotal: number;
  cases: number;
}

export interface AgentRunStats {
  evalRunId: string;
  startedAt: string;
  meanQuality: number;
  passRate: number;
  tokensTotal: number;
  cases: number;
  golden: TierStats | null;
  production: TierStats | null;
}

export interface Report {
  agents: Array<{
    agentName: string;
    latestRun: AgentRunStats;
    previousRun: AgentRunStats | null;
    delta: number | null;
  }>;
}

export interface ScoreRow {
  id: string;
  targetId: string;
  name: string;
  value: number;
  comment: string | null;
  correction?: unknown;
  createdBy?: string;
  createdAt?: string;
}

export interface EvalResultRow {
  id: string;
  output: unknown;
  tokensIn: number;
  tokensOut: number;
  model: string;
  pass: boolean;
  item: {
    id: string;
    input: unknown;
    expected: unknown;
    sourceTraceId: string | null;
    dataset: { agentName: string; tier?: 'golden' | 'production' | string };
  };
  scores: ScoreRow[];
}

export type CaseTier = 'golden' | 'production';

/** Run header only — results come from `/api/runs/:id/results?tier=…`. */
export interface RunDetail {
  id: string;
  trigger: string;
  gitRef: string;
  startedAt: string;
  completedAt: string | null;
  tiers: {
    golden: { total: number };
    production: { total: number };
  };
}

export interface RunResultsPage {
  tier: CaseTier;
  total: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  results: EvalResultRow[];
}

export interface AgentSessionRow {
  id: string;
  agentName: string;
  kind: 'chat' | 'workflow';
  status: string;
  startedAt: string;
  lastEventAt: string;
}

export interface AgentTraceRow {
  id: string;
  sessionId: string;
  turnId: string;
  index: number;
  systemInstructions: unknown;
  inputMessages: unknown;
  outputMessages: unknown;
  model: string;
  createdAt: string;
}

export interface SessionDetail extends AgentSessionRow {
  traces: AgentTraceRow[];
  annotations: ScoreRow[];
}
