export interface OtelEnv {
  CORALOGIX_DOMAIN?: string;
  CORALOGIX_SEND_DATA_KEY?: string;
  INFR_ENV?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_TRACES_SAMPLE_RATE?: string;
  OTEL_GENAI_CAPTURE_CONTENT?: string;
}

export interface OtelConfig {
  enabled: boolean;
  endpoint: string;
  apiKey: string;
  application: string;
  subsystem: string;
  sampleRate: number;
  captureGenAiContent: boolean;
}

const DEFAULT_DOMAIN = 'eu2.coralogix.com';

export function resolveOtelConfig(env: OtelEnv): OtelConfig {
  const apiKey = env.CORALOGIX_SEND_DATA_KEY ?? '';
  const subsystem = env.OTEL_SERVICE_NAME ?? '';
  const rate = Number(env.OTEL_TRACES_SAMPLE_RATE);
  return {
    enabled: apiKey.length > 0 && subsystem.length > 0,
    endpoint: `https://ingress.${env.CORALOGIX_DOMAIN || DEFAULT_DOMAIN}`,
    apiKey,
    application: `ice-nine-${env.INFR_ENV ?? 'unknown'}`,
    subsystem,
    sampleRate: Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : 1,
    captureGenAiContent: env.OTEL_GENAI_CAPTURE_CONTENT === 'true',
  };
}
