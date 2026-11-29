import { describe, expect, it } from 'vitest';
import { buildReport } from '../src/server/report';

const run = (
  id: string,
  startedAt: string,
  results: Array<{ agentName: string; value: number; pass: boolean; tokens: number; tier?: 'golden' | 'production' }>,
) => ({
  id,
  startedAt: new Date(startedAt),
  results: results.map((r, i) => ({
    id: `${id}-${i}`,
    pass: r.pass,
    tokensIn: r.tokens,
    tokensOut: 0,
    item: { dataset: { agentName: r.agentName, tier: r.tier ?? 'golden' } },
    scores: [{ name: 'quality', value: r.value }],
  })),
});

describe('buildReport', () => {
  it('computes per-agent mean quality, pass rate, and delta vs previous run', () => {
    const report = buildReport([
      run('r2', '2026-07-20', [
        { agentName: 'chat', value: 0.9, pass: true, tokens: 100, tier: 'golden' },
        { agentName: 'chat', value: 0.7, pass: true, tokens: 100, tier: 'production' },
      ]),
      run('r1', '2026-07-13', [{ agentName: 'chat', value: 0.6, pass: false, tokens: 100, tier: 'golden' }]),
    ]);
    const chat = report.agents.find((a) => a.agentName === 'chat')!;
    expect(chat.latestRun.meanQuality).toBeCloseTo(0.8);
    expect(chat.latestRun.passRate).toBe(1);
    expect(chat.delta).toBeCloseTo(0.2);
    expect(chat.latestRun.golden?.meanQuality).toBeCloseTo(0.9);
    expect(chat.latestRun.golden?.cases).toBe(1);
    expect(chat.latestRun.production?.meanQuality).toBeCloseTo(0.7);
    expect(chat.latestRun.production?.cases).toBe(1);
  });

  it('delta is null with a single run', () => {
    const report = buildReport([run('r1', '2026-07-20', [{ agentName: 'chat', value: 0.5, pass: false, tokens: 1 }])]);
    expect(report.agents[0]!.delta).toBeNull();
  });

  it('nulls a tier when the run has no cases of that tier', () => {
    const report = buildReport([
      run('r1', '2026-07-20', [{ agentName: 'chat', value: 1, pass: true, tokens: 1, tier: 'golden' }]),
    ]);
    expect(report.agents[0]!.latestRun.golden?.cases).toBe(1);
    expect(report.agents[0]!.latestRun.production).toBeNull();
  });
});
