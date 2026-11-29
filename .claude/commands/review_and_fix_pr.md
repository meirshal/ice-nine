Review pull request #`$ARGUMENTS`, fix what is wrong with it, and make sure its
preview environment comes up.

You are running unattended, as the second pass after
`/implement_linear_ticket`, in a fresh session. Read the change as a reviewer
who did not write it. You have roughly 20 minutes: when that is nearly spent,
stop waiting and report what you know.

## Steps

1. **Load the change**: `gh pr view $ARGUMENTS`, `gh pr diff $ARGUMENTS`. If
   the PR title carries a Linear ticket ID and the Linear MCP server is
   available, read the ticket — it is the spec you are reviewing against.
2. **Review the diff** for, in this order:
   - Does it do what the ticket asks — all of it, and nothing unrelated?
   - Correctness bugs and unhandled failure paths.
   - Tests: is the new behaviour covered, and were any tests weakened?
   - Does it follow the existing pattern in `AGENTS.md` for this kind of
     change, or did it invent a second way of doing something?
3. **Fix real problems** you found. Commit and push to the PR branch. Leave
   matters of taste alone.
4. **Wait for the PR checks**: `gh pr checks $ARGUMENTS --watch --interval 30`.
   - A check fails because of this change → read the log
     (`gh run view <run-id> --log-failed`), fix it, push, wait again. At most
     two fix rounds.
   - A check fails for a reason outside the change (a Cloudflare or Pulumi
     authentication/permission error, a missing secret, a runner problem) →
     do NOT retry. Record the failing job and the exact error for the report.
5. **Find the preview environment.** Once the checks pass, the PR has a
   comment starting "Preview Environment available at:" — read the App URL
   from it (`gh pr view $ARGUMENTS --json comments`). Request the URL once:
   a redirect to the Cloudflare Access login means the environment is up; a
   5xx or a DNS failure means it is not. You cannot log in — do not try to
   get past Access.
6. **Report** (below).

## Constraints

- The security rules in `AGENTS.md` apply in full.
- Never merge the PR, never force-push, never push to `main`.
- Never deploy, run `pulumi up`, or run migrations yourself — pushing to the
  branch is what updates the preview.
- Do not edit `.github/workflows/` or `.github/actions/` unless the PR is
  already about CI.

## Report (MANDATORY)

Your last two actions, in this order:

1. **One comment on the PR** with: what you reviewed, what you fixed (commit
   by commit), what you left for a human and why, and the state of the
   checks.
2. **One comment on the Linear ticket** (when there is one and the Linear MCP
   server is available) with: the PR link, the preview App URL, and the
   "What to look at in the preview" list from the PR body. If the preview did
   not come up, say that instead, with the failing job and error.
