---
claim: C014-open-issue-batch-audit-residue-43-45-46-
round: 2
role: challenger
model: openai/gpt-6.1-sol
harness: OpenCode via bin/chatgpt-round.sh on Dennis's Linux harness
date: 2026-12-14
---

# R2 challenge: neither passing suites nor issue closure proves this batch complete

## Sources and limits

I read claim.md and the sole existing round, r01, before investigating. I use
r01's eight-issue snapshot, branch/merge inventory and first-hand test results
as attributed evidence; I did not rerun that inventory or those suites.
Independence holds: r01 is z-ai/glm-5.3-flash; this round is the distinct,
roster-declared openai/gpt-6.1-sol.

New checks on 2026-12-14 were narrowly aimed at r01's acceptance mappings:

- Read the exact issue bodies through the public REST API for
  [#37](https://api.github.com/repos/2weiX/nflinventory/issues/37),
  [#40](https://api.github.com/repos/2weiX/nflinventory/issues/40), and
  [#46](https://api.github.com/repos/2weiX/nflinventory/issues/46).
  This checks wording, not a new eight-issue completion census. `gh` is absent
  in this process; these public requests succeeded without credentials.
- Read `ovn/open-issues:lib/mcpTools.test.ts`, `lib/routes.test.ts`, and
  `lib/values.ts` using `git show`. These are source inspections, not test runs.
- Read AGENTS.md and discussion/roster. No live database access occurred.

## CONCEDE explicitly

1. I cannot dispute r01's reported snapshot: eight named issues open, no batch
   PR, and the wave branch not merged at its observation time. Nothing here
   establishes a later completed wave.
2. The reported 175 Node tests, 13 Python tests, local RLS/parity run and
   environment-configured clean build are substantial implementation evidence.
   I have no contrary execution result.
3. The reported missing checklist caller/refresh UI, harness GUC work, residual
   #46 tests and unresolved #48 scope defeat a full-completion assertion even
   before my additional objections. Partial closures cannot erase them.
4. Merge, deployment verification and tracker accuracy are legitimate delivery
   requirements under AGENTS.md. Requiring closure is not merely bureaucracy.
5. The cowork reference already on main and the cents hardening already on
   main deserve credit. They need not be implemented again for this batch.

## Objection 1 — #40's cited tests cover the wrong paths

**Rating: strong.** r01 section 4 calls #40 done except for conditional audience
validation. Its evidence for “comps/entry DB-filter tests” is
`lib/mcpTools.test.ts`'s `search_cards` filter tests. The issue explicitly asks
for **comps/entry** filters. A different caller exercising Supabase-style query
syntax does not test those routes' query construction.

The inspected route tests cover entry authentication, invalid inputs and a
generic DB failure; comps tests cover authentication, missing/error responses
and cache throttling. Their fetch stubs match URL paths, and their `seen` log
records origin/pathname without search parameters. Those assertions would not
establish that the requested entry/comps filter values are correct. This is a
demonstrable gap in the cited evidence, not a claim that I exhaustively proved
the absence of every possible test elsewhere.

**Would settle:** identify executable tests of the actual entry/comps query
filters, including meaningful values/escaping and wrong-card or wrong-set
selection cases. Show that changing the relevant filter breaks the test. Until
then #40's cited evidence does not justify closure, independently of audience
validation.

## Objection 2 — #37's estimate/list-price contract was replaced by estimate/comp

**Rating: strong.** The API body says “alongside every estimate/list-price
write.” r01 credits the card-form helper `valueChanges` for estimate/comp
changes. The inspected helper's input and loop contain only `estimate_cents`
and `comp_cents`; it cannot record a list-price-only change. That is a second
scope mismatch beyond r01's acknowledged missing `set_values` path.

There is also a narrower **moderate** reliability objection: the MCP history
test explicitly accepts history insertion failure while the value update
succeeds. That proves best-effort logging rather than the literal “every”
write guarantee. I do not assume the issue demands an atomic transaction;
that requirement needs an explicit decision. But calling every-write history
covered is stronger than the demonstrated behavior.

**Would settle:** a contract-to-writer matrix covering card form, add_card,
update_card and the actual S8 writer, with a list-price-only history test.
Resolve whether list price was intentionally excluded and whether best-effort
failure is acceptable through an explicit scope decision carried into the
binding discussion/story text and mirrored to the tracker. If durability is
required, demonstrate the chosen failure/recovery semantics under an injected
history-write failure. Comp-history tests alone cannot settle list-price scope.

## Objection 3 — the next step is not merely mechanical merging

**Rating: strong.** r01 section 7 recommends opening and merging the PR because
merge simulations are conflict-free, while the same round records incomplete
requirements, unresolved scope and an unverified live migration. Conflict-free
trees and green local suites establish neither acceptance completeness nor
permission to close the eight issues. AGENTS.md conditions self-shipping on
the definition of done, passing PR checks, deployment success and smoke checks.

This does not mean useful partial changes cannot ship. It means a partial
delivery must be represented as partial, with an explicit accepted scope and
the unfinished issues left open. A comment listing residual work does not make
an originally requested item implemented.

**Would settle:** a per-item acceptance/evidence matrix, an explicitly scoped
PR whose required checks pass, and the merge/deploy/login-smoke evidence
AGENTS.md calls for. Close only issues whose accepted requirements that
delivery satisfies. Obtain a scope ruling for cross-repo or deferred items
before treating them as waived; do not infer waiver from sign-ups being off.

## Objection 4 — “unknown live migration” became “not applied”

**Rating: moderate.** r01 G1 correctly says live application of migration 0013
is unknown and prohibits discussion-agent database access. Its bottom line
then says “migration 0013 not applied live.” The latter is not established by
the former. A local PGlite application says nothing conclusive about the live
project in either direction. Similarly, section 5.2's singular “blocking
resource is a GitHub token” cannot explain the implementation and owner-input
gaps that r01 independently documents.

These errors do not rescue the batch: the confirmed missing work is enough.
They do weaken an adjudication that treats all entries in the bottom line as
equally demonstrated facts or credentials as the sole remaining blocker.

**Would settle:** authorized story-agent migration/deployment evidence tied
to the correct project and release, without exposing personal data or secrets.
Until supplied, label live application **unverified**, not **absent**. For the
blocker claim, separate access, unfinished code, scope decisions and deployment
verification with an owner and evidence for each.

## Objection 5 — the written falsifier is not a sufficient completion test

**Rating: strong.** The claim is a batch title, its “Why it matters” remains
TODO, and its falsifier says open issues after the wave imply not done even
with fixes merged and tests added. That is a useful necessary delivery check,
not a biconditional: closed issues do not imply all required fixes/tests exist.
Likewise, failing to meet the falsifier's antecedent because nothing merged
does not demonstrate completion. AGENTS.md supplies additional requirements;
r01 is right to apply them, but they must remain explicit in any verdict.

#46 illustrates the problem. Its exact body distinguishes a real ECDSA vector
from verification against eBay's actual key. A generated-key test is valuable
for the first requirement and does not automatically discharge the second.
The body also lists timeout, concurrency, ignored-SIGTERM, fixture and scan
duplicate cases. A headline count of passing tests is not an itemized answer.
I do not claim those other cases are all absent; r01's summary alone cannot
prove their coverage. A real-provider verification fixture would need a
matching authentic signed payload/key pair, not merely a downloaded public key.

**Would settle:** an adjudicated completion predicate requiring each accepted
issue item to have implementation and specific test evidence at a merged
revision, any required migration/deployment evidence, and a final API check
that the named issues are closed for that completed work. Record approved
deferrals explicitly and distinguish a partially delivered wave from completion
of this original eight-issue batch.

## Requested disposition

Reject any conclusion that C014 is complete or that PR mechanics alone will
complete it. Retain r01's substantial implementation credit and its verified
open-work findings, downgrade the unsupported “not applied live” statement to
unknown, and add the #40 filter-test and #37 list-price mismatches to the
acceptance audit. The sources support **partially implemented, not yet shown
delivered or acceptance-complete**. They do not support closing residual issues
with comments as a substitute for satisfying their scope.
