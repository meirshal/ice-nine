import { getInvocation } from './context';

export interface MetricPoint {
  name: string;
  value: number;
  attributes: Record<string, string | number | boolean>;
  timeMs: number;
}

export function emitGauge(
  name: string,
  value: number,
  attributes: MetricPoint['attributes'] = {}
): void {
  const inv = getInvocation();
  if (!inv?.config.enabled) return;
  inv.buffer.addMetric({ name, value, attributes, timeMs: Date.now() });
}
