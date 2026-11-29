---
name: fresh-eyes-review
description: Read-only full-feature-branch (merge-base...HEAD) spec-vs-code review by a context-isolated subagent, delivered as a PR-style artifact report for the human to review and decide on. Changes NOTHING — no fixes, no commits, no spec edits. Always reviews the entire branch tip vs main, never a single commit. Use when a feature branch claims to implement a written spec and you want findings that survive adversarial re-checking, not a single review pass.
---

# Fresh-Eyes Review

Review a **feature branch** against its design spec using a reviewer subagent
that knows **nothing** except the spec, and deliver the findings as an
artifact report. Proven on the feedback-loop build (3 rounds, 8 Important findings fixed,
every fix independently re-verified, one finding confirmed live on a
production dashboard).

## SCOPE = ENTIRE FEATURE BRANCH (non-negotiable)

The unit of review is the **whole branch tip relative to main**, not the
latest commit, not "what changed since yesterday", not an uncommitted
working tree.

```bash
MERGE_BASE=$(git merge-base origin/main HEAD)   # or origin/master / develop
git log --oneline ${MERGE_BASE}..HEAD           # EVERY commit on the branch
git diff --stat ${MERGE_BASE}...HEAD            # triple-dot = full branch change
git diff --name-only ${MERGE_BASE}...HEAD
git diff ${MERGE_BASE}...HEAD
```

**Forbidden scope shrinks:** `git show HEAD`, `git diff HEAD~1`, reviewing
only today's commits, or sampling a subset of files on a large PR without
stating residual risk. If the branch has N commits, all N are in scope.

Record `mergeBase`, `headSha` (`git rev-parse HEAD`), commit count, and file
count in the report header. If the reviewer only covered the tip commit on a
multi-commit branch, do **not** publish — re-spawn to finish the range.

Canonical pi package (viewer + stricter schema): `pi-fresh-eyes-review`.

## THE GOAL IS THE REPORT, NOT THE FIX

**A run of this skill changes nothing.** No code edits, no commits, no spec
or ticket updates, no "quick wins" along the way — the reviewer subagent is
read-only by prompt, and the controller is read-only by this rule. The
deliverable is the artifact report, produced so the HUMAN can read it, ask
questions, and decide what happens next: fix now, ticket, accept, or
re-review. Every step past the report (fixing, live verification, spec
amendments, the next round) runs only after the human has explicitly
directed it — and each such direction authorizes that step, not the loop.

If you finish the report and see obvious one-line fixes: resist. List them,
rank them, explain them in the report — and stop.

## Why context isolation is the point

A reviewer who watched the implementation inherits its assumptions and its
blind spots. The reviewer here gets exactly one input — the spec — and must
discover the code cold. This produces findings the implementers cannot see:
in practice, each round found real defects that session-context reviews had
missed, including ones whose unit tests *asserted the buggy behavior*.

Two rules make it work:

1. **The spec is exported verbatim to a file** and is the reviewer's ONLY
   pre-supplied context. If the spec lives elsewhere (Linear, Notion), copy
   it out exactly — including any "as-built amendments" section, which
   governs where it conflicts with the body. Do not summarize it, do not
   annotate it with what you know.
2. **Each round gets a NEW reviewer with no knowledge of previous rounds.**
   Never tell round N what round N-1 found — independent rediscovery is the
   verification. A fix is only "verified" when a blind reviewer marks the
   invariant OK without knowing it was ever broken.

## The loop — and where the human sits in it

```
ONE SKILL RUN (read-only):
  export spec → spawn blind reviewer → controller re-verifies findings
                                                │
                                        publish REPORT → STOP
                                                │
                              HUMAN reads, asks questions, decides
                                                │
        ┌───────────────────────────────────────┤
        │ (only on explicit direction)          │
  fix Criticals/Importants → live verification → re-review (new blind
                                                  agent, new skill run)
```

Steps 1–3 + the report are one skill run. Fixing, live verification, spec
updates, and the next round each happen only when the human directs them
after reading the report. When the loop does run to convergence, expect 2–3
rounds: round 1 finds self-reporting defects (numbers the system lies
about), round 2 finds the layer beneath, round 3 finds scale/documentation
edges. A round with no new Criticals/Importants — or a human decision to
ticket the remainder — ends the loop.

### 1. Establish full-branch scope + export the spec

Write the authoritative spec verbatim to a scratch file. Resolve the **entire
feature branch** range (never a single commit):

```bash
MERGE_BASE=$(git merge-base origin/main HEAD)
HEAD_SHA=$(git rev-parse HEAD)
git rev-list --count ${MERGE_BASE}..HEAD    # commitsAhead
git diff --name-only ${MERGE_BASE}...HEAD | wc -l
```

### 2. Spawn the reviewer

Use the most capable model available, run in the background. The prompt
template is in [reviewer-prompt.md](reviewer-prompt.md) — fill in the spec
path, repo path, branch, base ref, merge-base, HEAD SHA, commits-ahead, and
files-changed. Non-negotiable elements:

- **Full branch scope.** Reviewer starts with
  `git diff {MERGE_BASE}...HEAD` and `git log {MERGE_BASE}..HEAD` — not
  `git show HEAD` / `HEAD~1`.
- **Read the spec FIRST (after scope), in full.** It is the requirements document.
- **Forbidden directories**: any implementation-narrative artifacts —
  `.superpowers/`, `docs/superpowers/`, plan/progress/report markdown.
  Reading them contaminates the fresh perspective.
- **Read-only, static.** No edits, no builds, no test runs.
- **Verify invariants in code, not comments.** Every guarantee the spec
  states ("never blocks a turn", "X is stripped", cap values) gets a label:
  OK-VERIFIED / CONFIRMED-DIVERGENCE / SUSPECTED.
- **Concrete failure scenarios** on every quality finding, with file:line.
- **Scope attestation** in the final message (commit/file counts inspected).
- The final message IS the report (subagents can't reliably write files).

### 3. Controller re-verifies before publishing

Reviewers are sometimes wrong or imprecise. Before the report goes out:

- **Scope audit:** reviewer's commit/file counts must match the branch range.
  If they only covered the tip commit on a multi-commit branch, do not
  publish — re-spawn to finish.
- Re-check each Critical/Important claim in the code yourself (a grep and a
  read, not a re-review — and still zero modifications). The report must only
  carry claims you verified; mark anything you couldn't confirm as such. Two
  real outcomes from the feedback-loop build: one finding's REMEDY changed shape entirely once
  runtime context was checked (waitUntil is a no-op in Durable Objects); the
  report is where that nuance belongs, so the human decides with it in hand.

Then publish the report (step 7 below) and STOP. Everything after this line
runs only on the human's explicit direction.

### 4. Fix (on direction only)

Fix Criticals and Importants on the branch — small targeted commits with
tests. Two test rules learned the hard way:

- If an existing test **asserted the buggy behavior** (unrealistic fixture,
  wrong expectation), flip it as part of the fix and say so in the commit.
- New tests must simulate the REAL shape (e.g. real event streams omit the
  field your fixture included — that's how the bug hid).

Minors: fix if trivial, otherwise ticket them. Never dispatch fixes for
findings you haven't re-verified — and never fix anything the human hasn't
asked to have fixed.

### 5. Verify live (on direction only)

Static review + unit tests are not enough — deploy where the code actually
runs (preview env) and drive the real flows, checking the real stores.
Findings about *numbers the system reports* (costs, budgets, counters) can
only be verified by comparing before/after values on real runs. In the feedback-loop build,
live verification both proved fixes (token columns 0 → 34k) and confirmed a
predicted defect on a production dashboard (a 0.32 score for exactly the
reason the reviewer gave) — evidence no static argument can match.

### 6. Re-review (on direction only)

Spawn a NEW reviewer with the IDENTICAL prompt (same spec, same rules, no
memory). Its report tells you three things: which fixes hold (invariants now
OK-VERIFIED), what the next layer of findings is, and whether you've
converged. Stop when a round adds no Criticals/Importants you intend to fix.

### 7. Report as an artifact — the skill run's ONE deliverable

Publish one Artifact page, updated in place each round (same file path →
same URL; use version labels). Write it so the human can review, question,
and decide from the page alone: every finding actionable without
re-derivation, remedies described (not applied), trade-offs stated where
the right call isn't obvious. Structure — top-down first, drill-down below:

1. Sticky verdict bar: counts (fixed / open by severity / invariants
   verified / live-verification status).
2. Verdict paragraph + methodology note (who reviewed, what they could see).
3. Top-down walkthrough of the solution (pipeline diagram, package map) —
   written for a reader who wasn't there.
4. On round 1: "Proposed remedies" — one card per Critical/Important with
   the suggested fix and its cost, for the human to accept or decline. On
   later rounds (after fixes were directed): "The fixes, explained".
5. Live-verification table: before/after on real data (rounds where the
   human directed live verification).
6. Invariants verified (the positive space — what the review PROVED).
7. Findings: open first (ranked), resolved after, each linking into the code.
8. PR-style file browser: every changed file with a one-line explanation of
   its role, full diff collapsed by default, and review comments rendered
   inline at the flagged lines with FIXED/OPEN chips and round numbers.

### 8. Close the loop (on direction only)

Update the spec (as-built amendments + the reviewer's "things the spec
should document but doesn't" list — over-claiming specs are themselves
findings), update the ticket, and file the accepted-open findings as
follow-ups. A review that ends only in a chat message evaporates.

## Cost calibration

Each round is one capable-model subagent reading a full branch (~150–200k
tokens, ~5 minutes). Three rounds plus fixes and two live verifications is
the price of shipping a subsystem whose self-reported numbers can be
trusted. For small diffs, one round + fixes + one live check is usually
enough; keep the context isolation regardless — it's the cheap part.
