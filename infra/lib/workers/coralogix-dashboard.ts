/**
 * CoralogixDashboard — Pulumi DYNAMIC resource managing a Coralogix custom
 * dashboard via the dashboards HTTP API.
 *
 * WHY NOT THE BRIDGED `coralogix.Dashboard` RESOURCE: its `content_json`
 * attribute carries an explicit `ConflictsWith` validator against `name`
 * (and `description`/`layout`/`variables` — provider source,
 * `internal/provider/dashboards/dashboard_schema/v4.go`, verified
 * 2026-08-02), while Pulumi's engine auto-names the `name` input of bridged
 * resources even when omitted. Three live attempts to reconcile this
 * failed; this dynamic resource talks to the
 * same HTTP API the `cx` CLI uses and sidesteps the bridge entirely.
 *
 * Endpoint (live-verified 2026-08-02 against EU2):
 *   POST   https://api.<domain>/mgmt/openapi/latest/v1/dashboards/dashboards
 *   PUT    …/dashboards/dashboards           (replace; id inside body)
 *   DELETE …/dashboards/dashboards/<id>
 *
 * The committed dashboard JSON is the source of truth; `diff` compares the
 * (env-rewritten) content so `pulumi preview` reports dashboard changes and
 * `pulumi up` applies them. `pulumi destroy` deletes the dashboard.
 *
 * The API key reaches the dynamic provider THROUGH the resource inputs
 * (marked secret by the caller) — dynamic providers run at deploy time in
 * the CLI process, so `process.env` is also available, but inputs keep the
 * dependency explicit and preview-safe.
 */

import * as pulumi from '@pulumi/pulumi';

interface DashboardInputs {
  /** Full dashboard definition: the `dashboard` object (name inside). */
  contentJson: string;
  apiKey: string;
  /** Coralogix region domain, e.g. `eu2.coralogix.com`. */
  domain: string;
}

interface DashboardOutputs extends DashboardInputs {
  dashboardId: string;
}

function apiUrl(domain: string, id?: string): string {
  const base = `https://api.${domain}/mgmt/openapi/latest/v1/dashboards/dashboards`;
  return id ? `${base}/${id}` : base;
}

/** Minimal fetch-response surface (infra tsconfigs lack DOM lib types). */
interface FetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

async function call(
  method: string,
  url: string,
  apiKey: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const res = (await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })) as unknown as FetchResponse;
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`coralogix dashboards ${method} ${res.status}: ${text.slice(0, 400)}`);
  }
  try {
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The API accepts `{ dashboard: {...} }`; committed files use that shape. */
function parseContent(contentJson: string): { dashboard: Record<string, unknown> } {
  const parsed = JSON.parse(contentJson) as Record<string, unknown>;
  const dashboard = (parsed.dashboard ?? parsed) as Record<string, unknown>;
  // Any id inside the committed JSON is informational — state owns the real
  // one, and create must never send a stale id.
  const { id: _dropped, ...rest } = dashboard;
  return { dashboard: rest };
}

const dashboardProvider: pulumi.dynamic.ResourceProvider = {
  async create(inputs: DashboardInputs): Promise<pulumi.dynamic.CreateResult<DashboardOutputs>> {
    const payload = parseContent(inputs.contentJson);
    const resp = await call('POST', apiUrl(inputs.domain), inputs.apiKey, payload);
    const dashboardId =
      (resp.dashboardId as string | undefined) ??
      ((resp.dashboard as Record<string, unknown> | undefined)?.id as string | undefined) ??
      '';
    if (!dashboardId) {
      throw new Error(`coralogix dashboards create: no id in response: ${JSON.stringify(resp).slice(0, 200)}`);
    }
    return { id: dashboardId, outs: { ...inputs, dashboardId } };
  },

  async diff(
    _id: string,
    olds: DashboardOutputs,
    news: DashboardInputs,
  ): Promise<pulumi.dynamic.DiffResult> {
    const changed =
      olds.contentJson !== news.contentJson || olds.domain !== news.domain;
    // API-key rotation alone should not touch the dashboard.
    return { changes: changed, replaces: olds.domain !== news.domain ? ['domain'] : [] };
  },

  async update(
    id: string,
    _olds: DashboardOutputs,
    news: DashboardInputs,
  ): Promise<pulumi.dynamic.UpdateResult<DashboardOutputs>> {
    const payload = parseContent(news.contentJson);
    payload.dashboard.id = id; // replace targets the existing dashboard
    await call('PUT', apiUrl(news.domain), news.apiKey, payload);
    return { outs: { ...news, dashboardId: id } };
  },

  async delete(id: string, props: DashboardOutputs): Promise<void> {
    try {
      await call('DELETE', apiUrl(props.domain, id), props.apiKey);
    } catch (err) {
      // Dashboard may already be gone; deletion failure shouldn't block destroy.
      console.warn(`Warning: failed to delete Coralogix dashboard ${id}: ${err}`);
    }
  },
};

/** CORALOGIX_ENV region (e.g. `EU2`) → API domain (`eu2.coralogix.com`). */
export function coralogixDomain(): string {
  return `${(process.env.CORALOGIX_ENV ?? 'EU2').toLowerCase()}.coralogix.com`;
}

export class CoralogixDashboard extends pulumi.dynamic.Resource {
  public readonly dashboardId!: pulumi.Output<string>;

  constructor(
    name: string,
    args: {
      contentJson: pulumi.Input<string>;
      apiKey: pulumi.Input<string>;
      domain: pulumi.Input<string>;
    },
    opts?: pulumi.CustomResourceOptions,
  ) {
    super(
      dashboardProvider,
      name,
      { ...args, dashboardId: undefined },
      { ...opts, additionalSecretOutputs: ['apiKey'] },
    );
  }
}
