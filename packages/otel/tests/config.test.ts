import { describe, expect, it } from 'vitest';
import { resolveOtelConfig } from '../src/config';

describe('resolveOtelConfig', () => {
  const base = {
    CORALOGIX_DOMAIN: 'eu2.coralogix.com',
    CORALOGIX_SEND_DATA_KEY: 'test-key',
    INFR_ENV: 'dev',
    OTEL_SERVICE_NAME: 'api-app-1',
  };

  it('is enabled with key + service name and derives everything', () => {
    const c = resolveOtelConfig(base);
    expect(c.enabled).toBe(true);
    expect(c.endpoint).toBe('https://ingress.eu2.coralogix.com');
    expect(c.application).toBe('ice-nine-dev');
    expect(c.subsystem).toBe('api-app-1');
    expect(c.sampleRate).toBe(1);
    expect(c.captureGenAiContent).toBe(false);
  });

  it('is a no-op without the key', () => {
    expect(resolveOtelConfig({ ...base, CORALOGIX_SEND_DATA_KEY: undefined }).enabled).toBe(false);
  });

  it('is a no-op with an empty key', () => {
    expect(resolveOtelConfig({ ...base, CORALOGIX_SEND_DATA_KEY: '' }).enabled).toBe(false);
  });

  it('defaults domain to eu2 and parses sample rate + content flag', () => {
    const c = resolveOtelConfig({
      ...base,
      CORALOGIX_DOMAIN: undefined,
      OTEL_TRACES_SAMPLE_RATE: '0.25',
      OTEL_GENAI_CAPTURE_CONTENT: 'true',
    });
    expect(c.endpoint).toBe('https://ingress.eu2.coralogix.com');
    expect(c.sampleRate).toBe(0.25);
    expect(c.captureGenAiContent).toBe(true);
  });

  it('clamps invalid sample rates to 1', () => {
    expect(resolveOtelConfig({ ...base, OTEL_TRACES_SAMPLE_RATE: 'nope' }).sampleRate).toBe(1);
    expect(resolveOtelConfig({ ...base, OTEL_TRACES_SAMPLE_RATE: '7' }).sampleRate).toBe(1);
  });

  it('handles preview envs', () => {
    expect(resolveOtelConfig({ ...base, INFR_ENV: 'preview-abc123' }).application).toBe(
      'ice-nine-preview-abc123'
    );
  });
});
