---
claim: C012-feature-b-lots-select-n-cards-list-as-on
round: 2
role: challenger
model: openai/gpt-6.1-sol
harness: OpenCode via bin/chatgpt-round.sh
date: 2026-12-14
---

# R2 challenge: draft feasibility is not a working, exclusive, sale-safe lot

## Position and evidence boundary

**The feature is not demonstrated built.** R1 supports technical feasibility, but its
conclusion that the platform legs are “proven live” outruns its unpublished-only probes.
More importantly, the proposed happy path leaves ways for one physical card to be sold
twice or for a lot sale to be recorded only partially. These are direct threats to the
owner's ruling, not objections to the owner's decision to build lots.

I read claim.md and the existing R1 before consulting its cited owner brief. I reuse R1's
eBay findings without repeating research, calling either MCP, touching the database, or
creating objects. Additional local inspection is limited to the cited
`lib/ebayDraft.ts` and `supabase/migrations/0001_init.sql`; schema observations below are
about that initial schema, not a fresh audit of every later migration. Failure scenarios
are counterexamples the implementation must exclude, not reports of observed incidents.

## CONCEDE — what I could not dispute

- The owner explicitly wants multi-card lots and a sold cascade. The binding brief,
  lines 12–15 and 47–73, settles product intent; preference for singles cannot defeat it.
- R1 §§2.3–2.6 supplies concrete evidence that this account accepted one lot-shaped
  inventory item and one unpublished offer in category 261329. I have no evidence that
  eBay generally prohibits the proposed lot shape.
- Existing multi-selection, the single-card draft pipeline, and per-card sales rows are
  useful building blocks. There is no demonstrated architectural impossibility.
- R1 correctly identifies the title cap, missing lot implementation at its inspected
  revision, status/lot_id mismatch, server-side refusal requirement, and SKU integration
  gap. Repeating those discoveries would not strengthen this challenge.
- A computed `in_lot` state can satisfy the owner's behavior without literally adding
  that enum value, if it is consistent across inventory views and every write path.
- A manual mark-sold operation is explicitly allowed by the brief. Absence of automatic
  Feature-A import alone does not defeat that narrower acceptance path.

## Objections, calibrated and falsifiable

### O1 — Creation acceptance does not prove publishability or the UI journey
**Rating: strong against a “built/proven” conclusion; weak against feasibility.**

R1 defines L2 as publishability (§1), but its actual evidence is HTTP 204/201 for an
inventory item and an **unpublished** offer (§§2.3–2.4). Those calls establish draft
acceptance. They do not exercise publication validation, nor do they demonstrate the
inventory selection → generated text → persisted lot → sale journey. R1 itself reports
no lot build (§3.1). Its final “two platform legs are proven live” therefore cannot be
used as acceptance evidence for the full claim.

**Would settle:** a recorded UI acceptance run selecting several distinct cards and
producing exactly one persisted lot and one unpublished offer, with readable title
within 80 characters and a description identifying every selected card. Include a
seven-card case with long names, mixed sets, card numbers and parallels. Verify publish
orchestration with controlled responses and, where available, equivalent sandbox
publication. Production publishability remains unverified until an owner-authorized
real publication; the brief lines 123–126 expressly forbid publishing real objects now.
This distinction does not require blocking useful draft-only delivery.

### O2 — “Refuse individual drafts” does not establish exclusive membership
**Rating: strong.**

The proposed `lot_cards (lot_id, card_id, unique)` is underspecified (brief lines
49–54). If “unique” means the pair, it allows the same card in two lots. Even a
single `cards.lot_id` pointer is insufficient unless updates and membership rows are
kept consistent atomically. Two concurrent lot requests can both read a card as free.

There is also a reverse path R1's prospective draft guard does not solve: a card may
already have an individual active listing or a publishable individual draft **before**
joining the lot. Blocking creation of new drafts does not retire that existing object.
`listings` distinguishes draft/active states (0001 lines 67–79), and `createDraft`
can return an existing draft (`lib/ebayDraft.ts` lines 200–204). The owner would still
have two sale routes for one physical card.

**Would settle:** an enforced one-active-lot-per-card invariant and transactional
membership acquisition; concurrent overlapping-lot tests in which only one succeeds;
and tests rejecting sold, missing, foreign-owned, or individually active members.
Existing individual drafts need an explicit policy that prevents later publication
while reserved. Rejecting conflicted cards is sufficient; automatic remote withdrawal
is not required. Test both app and MCP entry points, including stale requests.

### O3 — Remote publication and local reservation can disagree
**Rating: strong.**

The brief reserves individual-listing refusal for an active lot “status listed” and
says publication sets that status (lines 53–54, 65). Without a specified transition
protocol, eBay can publish successfully and the subsequent local update can fail. The
lot is remotely live but locally draft, so its members appear individually listable.
A competing draft can also slip in between the eligibility check and publication.

This is grounded in an existing failure boundary, not hypothetical platform behavior:
`createDraft` explicitly handles remote success followed by local save failure
(`lib/ebayDraft.ts` lines 216–236). Its single-card offer-adoption pattern is useful,
but does not by itself reserve several cards across a publication attempt.

**Would settle:** a documented reservation/recovery protocol, with membership frozen
before the remote side effect, revalidation of drafts before publication, and
idempotent recovery by stable lot identity. Inject remote success/local-save failure,
lost publish response, and duplicate submission. Members must remain blocked while
the remote outcome is unknown; retries must recover one offer rather than create
another or silently release cards under a potentially live listing.

### O4 — N updates plus N sale rows is not yet an all-member sale guarantee
**Rating: strong.**

R1 §2.8 proves representability, not atomicity. If the fourth member update fails,
the first three must not remain sold while the rest remain available. Likewise a
manual mark-sold followed by Feature-A import must not insert a second set of sale
rows. The brief requires import idempotency (lines 38–39), but its suggested one-item
key must accommodate one lot event producing N card-sale allocations.

R1's cents observation also needs an invariant: dividing 1,000 cents among three
members cannot write 333 cents three times and lose a cent. This matters because
the existing `card_profit` view joins sales per card (0001 lines 96–109); duplicated
rows or incorrect allocations flow into reported proceeds/profit.

**Would settle:** a database-transaction integration test, not only a pure reducer:
sell a reserved lot, verify lot and every member sold, one allocation per member,
and allocations summing exactly to actual proceeds. Force failure midway and verify
no partial change. Replay the same operation and race manual sale against import;
both must converge on the same sale event and allocations. Fix membership at sale
time and preserve enough event identity for subsequent imports to resolve the lot.
Use deterministic remainder assignment and validate explicit allocation overrides.

### O5 — Same grader is not enough to reuse a single-card condition payload
**Rating: moderate.**

R1 §3.7 calls the rule a straightforward reduction needing no new eBay knowledge.
But the brief says all cards graded by the same grader, **not the same grade**.
A PSA 8 plus PSA 10 lot qualifies under that rule, while `conditionFor` returns a
single grade descriptor and `buildAspects` a single card's grade (lines 33–51,
77–80). Selecting one member's payload could falsely describe the other member.
The R1 live probe used USED_VERY_GOOD, so it does not resolve this graded-lot case.
I cannot establish from the supplied sources which grade descriptors Lots requires.

**Would settle:** category-specific condition/descriptor evidence and payload tests
for same grader/different grades, mixed graders, graded/raw, and incomplete grading
metadata. The description must preserve each member's real grade; no aggregate
descriptor should imply every card has a grade it lacks. This challenges the proposed
reuse mechanism, not the owner's settled mixed-lot rule.

### O6 — Marketplace currency needs explicit denomination, not an assumed conversion
**Rating: moderate.**

R1 §3.6 correctly exposes EBAY_US/USD versus historical EUR sales, but says to convert
“the same way the singles path does.” The inspected singles builder simply divides
integer cents by 100 and labels the result USD (`lib/ebayDraft.ts` line 121); that is
unit formatting, not foreign-exchange conversion. Conversely, the brief expressly
calls tool arguments dollars (line 18), so EUR history alone does not prove a USD lot
draft is wrong. The defect would be an undisclosed denomination or imported EUR
proceeds treated as USD, not merely choosing the US marketplace.

**Would settle:** explicit currency in the price prompt/result and a documented
currency rule shared by lot drafts and sale import. Test that a 10.00 USD input yields
1,000 USD cents and that an EUR sale is retained, converted under an explicit policy,
or rejected for review rather than silently relabeled. No FX service is inherently
required to settle this point.

## Recommendation to adjudicator

Accept feasibility and the owner's scope; reject any inference of completed feature
or proven production publishability. Carry O1–O4 into acceptance as observable
invariants, with O5–O6 resolved at the payload/accounting edges. A happy-path mock of
the sold loop and another accepted unpublished offer would leave the strongest
counterexamples untouched. I found no source-supported reason to abandon lots.
