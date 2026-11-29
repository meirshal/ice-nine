/**
 * Front-door rate limiting (Cloudflare WAF, `http_ratelimit` phase).
 *
 * Adds a zone-scoped rate-limit ruleset that throttles abusive clients hitting
 * the single public front-door hostname (web-app-1) before requests ever reach
 * the Worker. This is the edge-layer defense only — per-user token budgets,
 * queue-admission caps, and in-Worker limits are deliberately out of scope
 * (deferred).
 *
 * Uses the modern `cloudflare.Ruleset` resource (provider v6). A rate-limit
 * ruleset MUST be zone-scoped and live in the `http_ratelimit` phase; each rule
 * carries a `ratelimit` block describing the counter (characteristics, period,
 * threshold) plus the mitigation `action`.
 */
import * as pulumi from '@pulumi/pulumi';
import * as cloudflare from '@pulumi/cloudflare';

export interface CreateFrontDoorRateLimitArgs {
  /** Cloudflare zone ID that owns the front-door hostname. */
  zoneId: pulumi.Input<string>;
  /** Logical name (used as the Pulumi resource name). */
  name: string;
  /** Fully-qualified front-door hostname to protect, e.g. `dev.example.com`. */
  frontDoorHost: pulumi.Input<string>;
  /**
   * Requests allowed per client IP within `periodSeconds` before the action
   * fires. Defaults to 100.
   */
  requestsPerPeriod?: number;
  /**
   * Counting window in seconds. Cloudflare only accepts a fixed set
   * (10, 60, 120, 300, 600, 3600). Defaults to 10.
   */
  periodSeconds?: number;
  /**
   * How long (seconds) the block stays in effect after the threshold is first
   * crossed. Defaults to 60. Must be >= `periodSeconds`.
   */
  mitigationTimeoutSeconds?: number;
}

export interface FrontDoorRateLimitResult {
  ruleset: cloudflare.Ruleset;
}

/**
 * Create a conservative per-client-IP rate limit on the front-door hostname.
 *
 * Defaults: 100 requests / 10s per IP, blocked for 60s once tripped. These are
 * intentionally loose — they only catch runaway/abusive clients (scrapers,
 * credential-stuffing, accidental loops), not normal interactive browsing or
 * the chat WebSocket's control traffic. Tune per env if legitimate bursts trip
 * it.
 */
export function createFrontDoorRateLimit(
  args: CreateFrontDoorRateLimitArgs,
): FrontDoorRateLimitResult {
  const requestsPerPeriod = args.requestsPerPeriod ?? 100;
  const periodSeconds = args.periodSeconds ?? 10;
  const mitigationTimeoutSeconds = args.mitigationTimeoutSeconds ?? 60;

  // Match only traffic destined for the front-door host. `http.host` is the
  // request Host header; scoping the expression to it keeps the limit off any
  // other hostname that might share the zone.
  const expression = pulumi.interpolate`(http.host eq "${args.frontDoorHost}")`;

  const ruleset = new cloudflare.Ruleset(args.name, {
    zoneId: args.zoneId,
    name: args.name,
    description: 'Front-door per-client-IP rate limit (web-app-1).',
    kind: 'zone',
    phase: 'http_ratelimit',
    rules: [
      {
        action: 'block',
        description: `Rate limit front door: ${requestsPerPeriod} req / ${periodSeconds}s per client IP`,
        expression,
        ratelimit: {
          // Count per client IP address.
          characteristics: ['ip.src', 'cf.colo.id'],
          period: periodSeconds,
          requestsPerPeriod,
          mitigationTimeout: mitigationTimeoutSeconds,
        },
      },
    ],
  });

  return { ruleset };
}
