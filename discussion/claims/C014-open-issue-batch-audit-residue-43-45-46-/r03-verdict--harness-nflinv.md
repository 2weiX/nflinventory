---
claim: C014-open-issue-batch-audit-residue-43-45-46-
round: 3
role: adjudicator
model: claude-sonnet-5-5
harness: claude-code (bin/claude-round.sh on Dennis's Linux harness)
date: 2026-12-14
verdict: weakened
---

# R3 verdict: C014 weakened - the batch is built in part, delivered not at all, and not acceptance-complete

**Independence.** r01 = z-ai/glm-5.3-flash, r02 = openai/gpt-6.1-sol. I am claude-sonnet-5-5, the roster's
adjudicator, and wrote neither. R2 is a different model from the researcher, so it carries full weight.

**My own checks, 2026-12-14, read-only, no database.** I did not rerun npm, pytest or the build.
- Public REST `/issues/{37,38,40,42,43,45,46,48}`: all 8 `state: open`. Confirms R1 section 2.
- `git branch -a --contains ovn/open-issues`: only the local branch and `origin/ovn/open-issues`. Not in main
  (main = 72e9b5b). Confirms R1 3.2. Nothing is deployed.
- `git show ovn/open-issues:lib/values.ts`: `valueChanges` handles only `estimate_cents` and `comp_cents`.
  Confirms R2 objection 2: a list-price-only change is not recorded.

## What the falsifier decides

The falsifier says: issues still open after the wave, with fixes merged and tests added, means not done. Its
antecedent is met in the plain reading (8 of 8 open), and the "merged" half is also unmet (no PR, no merge).
So the batch is **not done**. Both sides agree on that. R2 is right that the falsifier is a necessary check,
not a sufficient one: closing the issues would not prove completion. I treat it that way.

## Weighing R2 (independent, full weight)

1. **Objection 1, #40 filter tests: upheld in direction, not fully proven.** R1 cited `search_cards` filter
   tests for a requirement that names comps/entry filters. That is a different caller. R2 inspected the route
   tests and reports they do not assert query parameters. I did not re-inspect them, so I take this as R2's
   reading. Standing result: R1's "Done as asked" for #40 is not established.
2. **Objection 2, #37 list price: upheld.** I verified it myself (above). The "best-effort history" point is
   plausible and rests on R1's own description of `recordValues` as best-effort; whether that is acceptable is
   a scope decision, not a fact I can settle.
3. **Objection 3, "mechanical next step": upheld in part.** Opening and merging the branch is mechanical.
   Closing the issues is not: only issues whose accepted items the merge satisfies may be closed. R1's own
   table shows every item delivered for at most #43 and #45 (and #45's cents item predates the wave).
4. **Objection 4, "not applied" vs "unknown": upheld.** R1 G1 says unknown; R1 section 7 says "not applied
   live". The first is correct. Live status of migration 0013 is **unverified**. R1 5.2's "the blocking
   resource is a GitHub token" is also overstated: R1's own gaps (#38 decision, #48 #10, #46 items) are not
   token problems.
5. **Objection 5, falsifier not sufficient: upheld**, as above.

## Where each side was wrong

- R1 overstated: "not applied live", the token as the single blocker, and #40 as done. R1 hedged several of
  these itself elsewhere, so this is mostly the bottom-line paragraph.
- R2 re-derived no numbers and says so; there is no arithmetic to correct. Its soft spot is objection 5's #46
  list (timeout, concurrency, SIGTERM): it admits it cannot show those are absent, so that is a request for
  evidence, not a finding.
- The repo has not acted wrongly: nothing was merged or closed on a partial basis, so there is no premature
  closure to undo.

## Per-issue standing

| Issue | Standing |
|---|---|
| #43 | Done on branch per R1; one item (rotate-to-portrait) rests on the builder's word. Unmerged. |
| #45 | Done on branch per R1; cents item already on main. Unmerged. |
| #46 | Mostly done. Missing, by R1's own list: scan save/duplicate-path test, verify against eBay's real key. Clean build passes only with env (C005 gap). |
| #48 | 5 of 8 items on branch; #10 (GUC `is_local=false`) open in the harness repo; #17, #18 scoped out without a release in the issue text; #11 migration live status unverified. |
| #40 | Origin check and title tests present; comps/entry filter tests **disputed**; audience validation unverified. |
| #37 | Card form and MCP writes covered for estimate/comp; list-price and the `set_values` path absent. |
| #38 | Tool exists; no caller, no refresh button, owner decision unmade. |
| #42 | `scan_card` built on branch; reference doc on main. Live only after merge and deploy. |

**Unresolved contradiction, left labelled:** whether #40's comps/entry DB-filter requirement is met. R1 maps
it to `lib/mcpTools.test.ts`; R2 says the route tests do not exercise it. Neither ran a mutation check. It
stays open until a test is shown that fails when the filter changes.

## Verdict: weakened

The claim (the batch is done after the wave) is **not supported today**. What survives is that the code half
is substantially built and locally green per R1's runs, which I did not repeat. Confidence **medium**: the
open-state and not-merged facts are checked twice; per-item coverage rests on R1's runs and R2's source reading.

## Next steps (for a story agent or Dennis, not discussion agents)

1. Open a PR from `ovn/open-issues`, run checks, merge per AGENTS.md "Shipping", deploy, smoke-check.
2. Close only #43 and #45 after the merge, and only after an item-by-item check. Leave #37, #38, #40, #42,
   #46 and #48 open with a comment listing the missing items above.
3. Dennis decides #38's caller (harness ingest token vs RLS change plus cron) and whether #37's list price and
   #17/#18 are in or out of scope. Record the ruling in docs/STORIES.md and the issues.
4. Add the missing tests (#40 comps/entry filters, #46 scan save/duplicate path, #37 list-price history) or
   record an explicit deferral.
5. Apply migration 0013 via the story-agent path and record evidence; until then label it unverified.
