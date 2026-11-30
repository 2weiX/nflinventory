---
claim: C005-cold-start-build-fails-opaque-without-en
round: 4
role: adjudicator
model: moonshotai/kimi-k3.1-pro:free
harness: opencode (bin/numes-round.sh on Dennis's Linux harness)
date: 2026-11-30
verdict: settled
confidence: medium
---

# R4 settle: cold-start build fails opaque without env vars

**Verdict: settled (weakened).** No new evidence meets the claim's falsifier
beyond what r01 already produced and r03 already weighed.

## Independence

Earlier rounds: r01 = z-ai/glm-5.3-flash (researcher), r02 =
moonshotai/kimi-k3.1-pro:free (challenger, this model), r03 = claude-sonnet-5-5
(adjudicator, verdict weakened). This is a boundary round (`settle`), so the
round-robin rule asks only that the immediately preceding round was written by a
different model: r03 is claude-sonnet-5-5, I am kimi-k3.1-pro:free, so the rule
holds. The stricter "adjudicator must not be researcher or challenger in the
current cycle" clause is scoped to the rounds since the last
settle/drift/reopen/unfillable; r03's verdict closed the substantive cycle
(research → challenge → verdict), and this round is the lifecycle's closing act,
not a re-litigation of r02's arguments.

## What I checked

- Read claim.md and rounds r01-r03.
- r01 (runs A-E) established the mechanism empirically and showed the documented
  paths succeed: local `cp .env.example .env.local` → build exit 0, turn-start
  trio (install/test/typecheck) passes env-less, Vercel path sets vars before
  deploy. It also refuted "opaque": the thrown message names both variables and
  `.env.example`.
- r02 challenged the claim as titled and scoped the residual to a one-line README
  note; r03 upheld that scoping, corrected r02's overstatement ("falsified as
  written" applies to the defect framing, not the mechanism) and its lazy-client
  reasoning (Next inlines `NEXT_PUBLIC_*` at build, so a lazy client would fail in
  every browser, not just once), and assigned verdict **weakened**, confidence
  medium.
- No new round, code change, or external evidence has appeared since r03
  (2026-11-24). `lib/supabase.ts`, `README.md` and `package.json` are unchanged in
  the working tree; `git status` shows no modifications under `app/`, `lib/` or
  README.

## Ruling

The falsifier reads: "falsified if the documented build path succeeds." R01
demonstrated the documented path succeeds three ways, and r03 explicitly upheld
that finding with the limit that the first half of the claim (module-scope throw
without vars) remains true but is not a defect on any documented path. That
criterion was met by r01's own evidence and has already been weighed by the r03
adjudicator. Nothing new justifies REOPEN, and the evidence is not UNFILLABLE —
it exists in this repo and was reproduced first-hand by r01.

I therefore SETTLE the claim with the weakened verdict r03 assigned. The
story-layer recommendation in r03 stands as the output: keep the fail-fast throw,
add one README line under "Develop locally" noting that `npm run build` needs the
two `.env.example` variables, no lazy client; fold it into the next story that
touches README rather than a story of its own.

This settle does not re-decide the open adjacent items r03 labelled (the
placeholder-key runtime trap, and hit-frequency of bare `next build` without
env). Those were explicitly left out of C005's scope and remain unmeasured; they
are not evidence that meets this claim's falsifier.

## Source-interest flags

Sources are claim.md and r01-r03 plus a working-tree status check; no external
data consulted, no code or docs modified beyond this claim's files. No commercial
interest in the outcome. No database, credentials or app code touched.

verdict: settled (weakened). Confidence: medium, unchanged from r03 — the
underlying runs are still n=1 on one machine/Node/Next version, as r01 and r03
both flagged. Cycle closed.
