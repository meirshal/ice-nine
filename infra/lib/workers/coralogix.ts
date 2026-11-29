/**
 * Coralogix provider wiring + per-env Send-Your-Data API key.
 *
 * Gated on `CORALOGIX_API_KEY`: when unset, `createCoralogixResources` creates
 * ZERO Coralogix resources and returns an empty-string output — stacks must
 * keep working (and `pulumi preview`/`up` must stay clean) for forks/environments
 * that haven't opted into Coralogix yet.
 *
 * Auth: `CORALOGIX_API_KEY` (management/team API key with Api-Keys:Manage
 * scope) + `CORALOGIX_ENV` (region, e.g. `EU2`) come from process env — CI
 * passes them as secrets, local `pulumi preview` without them exercises the
 * disabled path.
 *
 * Generated SDK: `pulumi package add terraform-provider coralogix/coralogix`
 * (terraform-provider-coralogix v3.7.0) emitted `infra/sdks/coralogix`,
 * wired into `infra/package.json` as `@pulumi/coralogix: file:sdks/coralogix`.
 *
 * SDK findings (see infra/sdks/coralogix/apiKey.ts):
 *   - Resource: `coralogix.ApiKey`.
 *   - Required args: `owner` (ApiKeyOwner), `permissions` (string[]),
 *     `presets` (string[]). `name` / `active` / `accessPolicy` are optional.
 *   - `ApiKeyOwner` = `{ organisationId?, teamId?, userId? }` — typed all
 *     optional, but LIVE-VERIFIED (2026-07-20, EU2): the API requires exactly
 *     one of the three. We require a team id (stack config `coralogixTeamId`
 *     or the CORALOGIX_TEAM_ID env var) and fail fast when missing.
 *   - Output carrying the secret value: `key.value` (a `pulumi.Output<string>`,
 *     already wrapped `additionalSecretOutputs: ["value"]` by the generated
 *     SDK) — NOT `key.result`.
 *   - Send-Your-Data keys use `presets: ['SendData']`. `permissions` is
 *     required by the schema even when a preset is used, so we pass `[]`
 *     (the preset alone grants send-data scope; see Coralogix docs on
 *     presets vs. explicit permissions).
 */
import * as pulumi from '@pulumi/pulumi';
import * as coralogix from '@pulumi/coralogix';
import { CoralogixDashboard, coralogixDomain } from './coralogix-dashboard';
import genAiDashboardContent from './genai-dashboard.json';

export function coralogixEnabled(): boolean {
  return Boolean(process.env.CORALOGIX_API_KEY);
}

export interface CoralogixEnvArgs {
  /** Environment slug, e.g. `dev`, `staging`, `prod`, or `preview-<slug>`. */
  envName: string;
  /** DLQ queue name — reserved for future Coralogix alert wiring keyed off the DLQ. */
  dlqName: string;
  /**
   * Optional Coralogix team id to own the minted key. Read by the caller from
   * its own Pulumi config (`coralogixTeamId`) — left unset lets Coralogix
   * infer the owning team from the management API key's scope.
   */
  teamId?: string;
  /**
   * Create alerts + the GenAI dashboard in addition to the Send-Your-Data
   * key. Reserved for the environment stack (dev/staging/prod) — preview
   * stacks pass this as `false` (or omit it) so ephemeral PR environments
   * don't spawn per-PR alert noise / dashboards that outlive the PR only
   * via a slower `pulumi destroy` cleanup path.
   */
  createAlertsAndDashboard?: boolean;
}

export interface CoralogixResourcesResult {
  /** Send-Your-Data ingestion key. Empty string when Coralogix is disabled. */
  sendDataKey: pulumi.Output<string>;
}

/**
 * Create the per-env Coralogix Send-Your-Data API key, gated on
 * `CORALOGIX_API_KEY`. No-ops (zero resources, empty output) when the env
 * var is unset so stacks that haven't opted into Coralogix keep working.
 *
 * When `args.createAlertsAndDashboard` is true (environment stack only), also
 * creates the three baseline alerts (error rate, DLQ non-empty, missed cron)
 * and the two dashboards (cost + GenAI) via the `CoralogixDashboard` dynamic
 * resource. See the alert SDK field-name notes below the key creation for
 * what was verified against `infra/sdks/coralogix`.
 */
export function createCoralogixResources(args: CoralogixEnvArgs): CoralogixResourcesResult {
  if (!coralogixEnabled()) {
    return { sendDataKey: pulumi.output('') };
  }

  // Live-verified 2026-07-20 (pulumi preview against EU2): the provider
  // REQUIRES exactly one of owner.teamId / userId / organisationId — the
  // earlier "backend infers the team from the key's scope" assumption was
  // wrong (`owner: {}` fails plan-time validation). The numeric team id is
  // shown as `user_account_id` by `cx iam users search` and in the UI under
  // Settings; pass it via stack config `coralogixTeamId` or the
  // CORALOGIX_TEAM_ID env var (CI does the latter).
  const teamId = args.teamId ?? process.env.CORALOGIX_TEAM_ID;
  if (!teamId) {
    throw new Error(
      'Coralogix is enabled (CORALOGIX_API_KEY set) but no team id was provided. ' +
        'Set stack config `coralogixTeamId` or the CORALOGIX_TEAM_ID env var.',
    );
  }

  const provider = new coralogix.Provider(`coralogix-${args.envName}`, {
    apiKey: process.env.CORALOGIX_API_KEY!,
    env: process.env.CORALOGIX_ENV ?? 'EU2',
  });
  const opts = { provider };

  const key = new coralogix.ApiKey(
    `send-data-${args.envName}`,
    {
      name: `ice-nine-${args.envName}-send-data`,
      owner: { teamId },
      presets: ['SendData'],
      permissions: [],
      active: true,
    },
    opts,
  );

  if (args.createAlertsAndDashboard) {
    createAlerts(args.envName, opts);
    createDashboards(args.envName);
  }

  return { sendDataKey: pulumi.secret(key.value) };
}

/**
 * Dashboards are managed by the `CoralogixDashboard` DYNAMIC resource (see
 * coralogix-dashboard.ts for why the bridged `coralogix.Dashboard` resource
 * is unusable with `content_json`). The committed JSON files are the source
 * of truth. Only ENV-SCOPED dashboards live here (GenAI — its queries
 * filter on the env's application name, so each environment stack creates
 * its own rewritten copy). The PER-PROJECT cost dashboard lives on the
 * SHARED stack (`infra/src/shared`) — one pane over this project's envs,
 * every query filtered to this solution; downstream solutions create their
 * own via parity port with their own `solution` selector.
 */
function createDashboards(envName: string): void {
  new CoralogixDashboard(`dashboard-genai-${envName}`, {
    contentJson: JSON.stringify(genAiDashboardContent).replaceAll(
      'ice-nine-dev',
      `ice-nine-${envName}`,
    ),
    apiKey: pulumi.secret(process.env.CORALOGIX_API_KEY!),
    domain: coralogixDomain(),
  });
}

/**
 * The three baseline alerts (environment stack only).
 *
 * SDK findings vs. the brief's sketch (validated against
 * `infra/sdks/coralogix/types/input.ts`, `AlertTypeDefinition*`):
 *   - `groupBies` lives on the top-level `Alert`, not nested under
 *     `logsThreshold` / `logsFilter` — matches the brief here.
 *   - `rules[].condition.timeWindow` (logs threshold) is a flat enum STRING
 *     like `"10_MINUTES"`, NOT `{ specificValue: 'MINUTES_10' }` as the
 *     brief sketched. Same for metric threshold's `ofTheLast` field name
 *     (not `ofTheLast: { specificValue }`) — also a flat string, and it
 *     additionally accepts Go-duration syntax (`"30m"`) per the SDK doc
 *     comment, but we use the enum form to match the brief's semantics.
 *   - `rules[].override` is a REQUIRED field on both logs- and
 *     metric-threshold rules (its own sub-fields are optional) — pass `{}`
 *     when no per-rule priority override is needed.
 *   - `AlertTypeDefinitionMetricThreshold.missingValues` is REQUIRED by the
 *     schema (no default) — pass `{ replaceWithZero: true }` explicitly.
 *   - `notificationGroup` is optional; omitted here (no routing/webhook
 *     wiring exists yet in this template — alerts fire into the Coralogix
 *     UI's default alert list, not out to Slack/PagerDuty/etc.). Forks that
 *     want paging should add `notificationGroup` + a `coralogix.Connector`.
 *
 * PromQL naming LIVE-VERIFIED 2026-07-20 against real dev data:
 * `cron_heartbeat{cx_application_name="ice-nine-dev", cron_spec=<5-min cron>}`
 * and `queue_backlog_messages{queue_name="dlq"|"main", cx_application_name=...}`
 * exist exactly as queried below (OTLP dots→underscores, resource attrs →
 * cx_* labels). The Lucene log-field names remain to be spot-checked once an
 * error-rate incident occurs.
 */
function createAlerts(envName: string, opts: { provider: coralogix.Provider }): void {
  new coralogix.Alert(
    `error-rate-${envName}`,
    {
      name: `[${envName}] error rate high`,
      priority: 'P2',
      typeDefinition: {
        logsThreshold: {
          logsFilter: {
            simpleFilter: {
              luceneQuery: `coralogix.metadata.applicationName:"ice-nine-${envName}" AND coralogix.metadata.severity:(Error OR Critical)`,
            },
          },
          rules: [
            {
              condition: { threshold: 10, timeWindow: '10_MINUTES', conditionType: 'MORE_THAN' },
              override: {},
            },
          ],
        },
      },
      groupBies: ['coralogix.metadata.subsystemName'],
    },
    opts,
  );

  new coralogix.Alert(
    `dlq-nonempty-${envName}`,
    {
      name: `[${envName}] DLQ non-empty`,
      priority: 'P1',
      typeDefinition: {
        metricThreshold: {
          metricFilter: {
            // Runbook: verify metric/label names against live Coralogix data.
            promql: `max(queue_backlog_messages{queue_name="dlq", cx_application_name="ice-nine-${envName}"}) > 0`,
          },
          missingValues: { replaceWithZero: true },
          rules: [
            {
              condition: { threshold: 0, forOverPct: 0, ofTheLast: '10_MINUTES', conditionType: 'MORE_THAN' },
              override: {},
            },
          ],
        },
      },
    },
    opts,
  );

  new coralogix.Alert(
    `missed-cron-${envName}`,
    {
      name: `[${envName}] cron heartbeat missing`,
      priority: 'P2',
      typeDefinition: {
        metricThreshold: {
          metricFilter: {
            // Runbook: verify metric/label names against live Coralogix data.
            promql: `sum(cron_heartbeat{cx_application_name="ice-nine-${envName}"})`,
          },
          missingValues: { replaceWithZero: true },
          rules: [
            {
              condition: { threshold: 1, forOverPct: 100, ofTheLast: '30_MINUTES', conditionType: 'LESS_THAN' },
              override: {},
            },
          ],
        },
      },
    },
    opts,
  );
}

