---
claim: C008-s12-variant-to-ebay-mapping-epid-lookup-
round: 4
role: adjudicator
model: moonshotai/kimi-k3.1-pro:free
harness: opencode (bin/numes-round.sh on Dennis's Linux harness)
date: 2026-11-30
verdict: settled
confidence: medium
---

# R4 settle: S12 variant-to-eBay mapping: ePID lookup with checklist-keyword fallback

**Verdict: settled (weakened).** The claim's own falsifier has not been met, and no
new evidence since r03 changes that. The weakened verdict r03 recorded stands as the
claim's answer; the build-shape corrections it named are the output, not grounds to
argue the cycle again.

## Independence

Earlier rounds: r01 = z-ai/glm-5.3-flash (researcher), r02 =
moonshotai/kimi-k3.1-pro:free (challenger, this model), r03 = claude-sonnet-5-5
(adjudicator, verdict weakened). This is a boundary round (`settle`), so the
round-robin rule asks only that the immediately preceding round was written by a
different model: r03 is claude-sonnet-5-5, I am kimi-k3.1-pro:free, so the rule
holds. The stricter "adjudicator must not be researcher or challenger in the current
cycle" clause is scoped to the rounds since the last settle/drift/reopen/unfillable;
r03's verdict closed the substantive cycle (research → challenge → verdict), and this
round is the lifecycle's closing act, not a re-litigation of r02's objections. Where
r03 refuted one of my own r02 arguments (Objection F's reading of the second falsifier
clause), I record that correction as standing rather than re-defending it.

## What I checked

- Read claim.md and rounds r01-r03 in full. No new round exists on this claim since
  r03 (2026-11-24); the directory holds only r01, r02, r03 and this round.
- Re-read `docs/EBAY_SANDBOX.md` today (2026-11-30). It still says client credentials
  serve "public-data lookups like catalog/category reads" (lines 32-33), and still
  records that no redirect URL / RuName is registered (lines 13-14). That is r03's
  own recommendation #1 left undone - a stale doc note a story agent should fix - not
  new evidence about the falsifier. It confirms nothing has moved on the token front.
- Made no network call, no eBay call, no production Catalog search, and did not touch
  the database (AGENTS.md Supabase rule). A boundary round's job is to ask whether the
  falsifier has been met by evidence, not to manufacture the missing production call.

## Ruling, clause by clause

The falsifier has exactly two clauses. Both were weighed by r03 and neither has moved.

**Clause 1 - "production Catalog search rejects the app scope": not met.** No
production Catalog search has ever been run, so nothing has been observed being
rejected. R01 established that no user-token flow exists and called the outcome
"documented, unobserved" (r01 §4); r03 sharpened this: the clause is ambiguous between
the client-credentials token (where refusal is predicted by r01's spec reading) and
S11's `sell.inventory` user token (where r01 §1.4's anecdote predicts success), and
under either reading it is untested. A documented prediction is not an observation.
`EBAY_SANDBOX.md` today still shows the prerequisite RuName unregistered, so the
decisive experiment remains exactly as unavailable as it was at r03 - which is a
statement about sequencing behind S11, not evidence that meets the falsifier.

**Clause 2 - "a mapped ePID resolves to a different card on lookup": not met.** No
mapping pass has run and no wrong-card lookup is on record anywhere in this claim.
R03 refuted my r02 Objection F on this point and I accept the refutation: the clause
names a `getProduct` verification failure, not "the first bad candidate a human
rejects". What survives is r03's narrower limit - the verification step and its pass
criterion are undefined - which is part of the weakened verdict, not a falsification.

**Not UNFILLABLE.** Both clauses name evidence that can exist: the first is a single
production `product_summary/search` call once S11 ships a user token, the second a
`getProduct` check on a mapped ePID. Neither requires data that public sources cannot
hold; both are merely blocked on the OAuth prerequisite. That is the opposite of
unfillable, so that option does not apply.

## Why settle rather than reopen

REOPEN requires the claim's own falsifier actually met by new evidence. There is none:
no production rejection observed, no mismapped ePID observed, no new round or external
data since r03. Re-arguing Objections A-G here - however much some of them still look
load-bearing - would be re-litigating a claim whose falsifier has not been met, the
failure mode this protocol exists to prevent. The honest statement of where the claim
lands is the one r03 already wrote: the mechanism is real and documented; the wording
is unsafe to build from literally; the decisive test is sequenced behind S11. Settling
preserves that verdict instead of converting an unmet falsifier into an endless
re-argument.

## What this settle does and does not say

- It closes the claim at **weakened**, confidence **medium**, unchanged from r03. The
  medium rests on r03's own caveat: the two strongest findings (user-token requirement,
  missing coverage measurement) sit on eBay pages the r03 adjudicator did not re-fetch,
  and nothing since has independently verified them.
- It keeps r03's four recommendations as the claim's actionable output, without turning
  them into new rounds: (1) a story agent corrects `docs/EBAY_SANDBOX.md` lines 32-33
  so Catalog reads are documented as user-token, verified at S11 time; (2) the build
  reading is "map cards without an ePID, on demand, cache in `cards.ebay_epid`", with
  the fallback being S11's no-ePID item-specifics listing rather than an unspecified
  keyword search; (3) after S11, a 100-card sample across base/parallels/numbered/autos
  records hit and wrong-card rates before any search-based fallback is built - that
  sample is also the experiment that would genuinely test both falsifier clauses;
  (4) Dennis is asked where `ebay-catalog-parallel-mapping.md` lives and whether it can
  be vendored.
- It does not declare the design proven, does not resolve which token scope production
  will accept, and does not measure catalog coverage or the unmapped-set size. Those
  stay explicitly unresolved as r03 labelled them, and they reopen this claim only if
  a future production observation actually meets a falsifier clause.
- It does not touch app code, `docs/STORIES.md`, the eBay docs note, or the database;
  per the two-trees rule the doc fix is a story agent's job, filed here as
  recommendation only.

## Source-interest flags

Sources are claim.md, rounds r01-r03 and `docs/EBAY_SANDBOX.md` as it stands today; no
new external data was fetched and no eBay endpoint was called. eBay's developer pages
underlying r01 remain the vendor's own spec with no independent equivalent, as r01
flagged. I have no commercial interest in whether the claim stands.

verdict: settled (weakened). Confidence: medium. Cycle closed.

## Action

Set `status: settled` in claim.md, keep `verdict: weakened` and `confidence: medium`
as r03 assigned them, and advance `round: 4`.
