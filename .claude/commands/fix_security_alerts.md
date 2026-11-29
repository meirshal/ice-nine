Fix open GitHub security alerts (Dependabot + code scanning).

## Steps

1. Check for open Dependabot security alerts using the dependabot-resolver
   agent, and for open code-scanning alerts with
   `gh api repos/{owner}/{repo}/code-scanning/alerts --paginate` (a 404 means
   code scanning is not enabled — skip that class). If there are no open
   alerts of either kind, exit successfully — do not create a branch or
   ticket.
2. Open a new branch from main: `security/fix-alerts-<YYYYMMDD>`.
3. If the Linear MCP server is available, create a new Linear ticket on the
   team that owns this repo for this fix. If Linear is not
   available, continue without a ticket.
4. Fix all alerts using the dependabot-resolver agent (code-scanning alerts:
   read the flagged code and fix the root cause yourself; dismiss as
   false_positive only after reading the code, with a documented reason).
5. Run `pnpm type-check` and `pnpm test` at the repo root. The pnpm lockfile
   must stay consistent (`pnpm install` reports no drift).
6. If tests pass, push the branch and open a pull request to `main` —
   include the ticket ID in the PR title when one exists. The PR body has
   three sections: **Fixed** (alert → change), **Dismissed** (alert →
   reason), **Needs human review**. Do NOT merge the PR. If tests fail,
   revert the offending fix, list it under "Needs human review", and if
   nothing mergeable remains print a detailed report instead of opening a PR.

## Constraints

- NEVER use GraphQL `vulnerabilityAlerts` as authority for "no alerts": that
  field silently returns EMPTY for viewers without the Dependabot-alerts
  permission — it cannot distinguish "zero alerts" from "no access". If the
  REST endpoint returns 403 "Resource not accessible by integration", STOP
  and report the missing App permission as a failure; do not conclude
  anything about alert counts.

- Prefer the smallest safe upgrade; never cross a major version just to
  silence an alert unless the advisory requires it — note it for human review
  instead.
- Never touch secrets or workflow permissions; never force-push.

## On Failure

If any step fails and you cannot recover, and you already created a Linear
ticket, you MUST add a comment on the ticket with a **detailed failure report**:

- **Steps completed**: which steps finished before the failure
- **Error**: the exact error message or reason for failure
- **What was attempted**: any recovery steps you tried
- **Suggestions**: what a developer should look at to resolve this manually
- **Link to workflow run**: `$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID`

## Report Outcome (MANDATORY)

Updating the Linear ticket with the outcome is your LAST action before
exiting. Do NOT exit without updating the ticket (if one was created).

- **Success** → add a comment on the ticket with: PR link, summary of fixes,
  and test results
- **Failure** → add a failure report comment (see On Failure above)
- **No alerts found** → exit successfully without creating a ticket or branch
