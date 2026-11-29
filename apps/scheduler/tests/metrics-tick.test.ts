import { describe, expect, it } from 'vitest';
import { collectQueueMetrics } from '../src/cron-jobs/metrics-tick';

describe('collectQueueMetrics', () => {
  it('emits three gauges per queue with metrics()', async () => {
    const emitted: Array<[string, number, Record<string, unknown>]> = [];
    const q = { metrics: async () => ({ backlogCount: 5, backlogBytes: 1024, oldestMessageTimestamp: Date.now() - 60_000 }) };
    await collectQueueMetrics(
      { main: q as never, dlq: q as never },
      (name, value, attrs) => emitted.push([name, value, attrs ?? {}])
    );
    expect(emitted.filter(([n]) => n === 'queue.backlog.messages')).toHaveLength(2);
    const dlqPoint = emitted.find(([n, , a]) => n === 'queue.backlog.messages' && a['queue.name'] === 'dlq');
    expect(dlqPoint![1]).toBe(5);
  });

  it('skips queues whose binding lacks metrics() (older runtime)', async () => {
    const emitted: unknown[] = [];
    await collectQueueMetrics(
      { main: {} as never, dlq: undefined },
      (...args) => emitted.push(args)
    );
    expect(emitted).toHaveLength(0);
  });
});
