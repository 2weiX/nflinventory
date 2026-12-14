---
claim: C011-feature-a-ebay-sales-import-getmyebaysel
round: 2
role: challenger
model: openai/gpt-6.1-sol
harness: opencode (bin/chatgpt-round.sh on Dennis's Linux harness)
date: 2026-12-14
---

# R2 challenge: a working SoldList call is not a correct sales import

## Scope and evidence

I read claim.md and the entire r01 before investigating. Independence holds:
r01 is z-ai/glm-5.3-flash; this round is openai/gpt-6.1-sol, declared in
discussion/roster. No earlier cycle or other round exists in this directory.

I reuse r01's API citations and reported live aggregates; I did not repeat its
research or query eBay or the inventory database. Those live results are reported
evidence, not measurements independently reproduced by this challenger. Additional
local evidence is docs/overnight-2026-12-14.md:7-45,47-67 and
supabase/migrations/0001_init.sql:1-109, read 2026-12-14. Examples below are
counterexamples to proposed rules, not claims that these cases occurred live.

**Position:** the transport is feasible. The claim that this populates inventory
correctly is not established. Several advertised rules can lose sales, mark the
wrong physical card sold, or misstate money even when every API request succeeds.
This argues for concrete acceptance conditions, not abandonment of Feature A.

## CONCEDE — what I could not dispute

- The existing account's IAF transport has reported successful calls. There is no
  supplied evidence that a new OAuth grant is necessary for this operation.
- SoldList is a real available source; r01 reports actual EUR transactions and
  combined orders. I have no evidence of impending deprecation or a rate problem.
- The owner explicitly requires NEW sold cards for unknown listings. Skipping
  unmatched history or making all unknowns manual-only would contradict that order.
- The schema can represent a sold card and its price/date in a linked sales row.
  The identified persistence additions are feasible additive work.
- No current nfl-prefixed SKUs were reported. That does not invalidate the SKU
  route for future app-originated listings, nor prove title parsing impossible.
- A bounded source does not make a useful ongoing sync impossible. It does limit
  what evidence can establish about completeness of the initial backfill.

## 1. ItemID-only idempotency can discard legitimate sales — strong

The owner's brief:31-39 says key on eBay item id. But r01:3.5-3.6 establishes that
the data unit is a transaction, potentially with quantity greater than one, not a
listing. A listing with two separately purchased copies can have one ItemID and
two legitimate sale events. A unique ItemID on sales suppresses the second event;
a unique ItemID on cards cannot express both physical copies. The schema explicitly
states one card row is one physical card (0001:2). Combined orders also require
flattening all their transactions, not selecting one child per wrapper.

This is stronger than r01:3.7's missing-column objection: implementing exactly its
suggested item-id uniqueness can introduce a correctness defect. The current
quantity-one sample does not establish that ItemIDs are never reused across sales.

**Would settle:** a sanitized fixture with two transactions sharing an ItemID,
one quantity-two transaction, and a multi-transaction Order. Show the chosen stable
sale-line identity (for example seller + ItemID + TransactionID, after validating
the actual response fields), its physical-copy mapping, and database enforcement.
Import twice and concurrently, then interrupt between card and sale writes and
retry. Every legitimate copy must have the intended sale, with no missing or
duplicate cards/sales. A deliberate narrower supported scope needs an explicit
resolution against the owner's completeness rule; silent dropping is not a pass.

## 2. A title identifies a card issue, not necessarily a physical copy — strong

The prescribed title parse uses year/brand/set/player/number (brief:31-38), while
the schema also distinguishes parallel, serial number, grader and grade
(0001:21-42), and permits multiple identical copies. Two inventory rows can share
every parsed attribute. Even a perfect title parser then cannot identify which
physical row sold. Missing distinguishing information is not cured by a high
similarity score or by selecting the first result. Conversely, a zero-candidate
result need not mean a genuinely unknown card: the title may omit identifying
fields that the inventory holds.

The reported absence of nfl SKUs makes this the principal correctness boundary
for the observed history, not an exotic fallback. The prefix route also needs
exactly-one-candidate validation within the correct owner's inventory; a truncated
UUID prefix is not a database-enforced unique key merely because it is deterministic.

**Would settle:** a labelled, sanitized fixture set covering duplicate copies,
base versus parallel, graded versus raw, missing numbers, and unique valid SKUs.
Show candidate sets and expected physical-row outcomes. Ambiguous candidates must
never mutate an arbitrary existing card, including when their title scores tie at
100%. A zero/multiple-prefix match must not silently select a row either. An
explicit rule for unresolved physical identity is required; parsing success alone
does not establish matching success.

## 3. The unknown/review branches do not yet reconcile with “every” — strong

The brief requires both creation of unknowns and review of uncertain title matches
without guessing (brief:35-38). The falsifier requires every sold item to
create-or-update a sold card with price/date. A review-only reply leaves that
requirement unmet for those items; automatic creation for every uncertain match
can duplicate a card already present. These are different states: definitely
unrepresented, ambiguous among existing cards, and unparseable.

There is a further concrete write constraint: new cards require card_number and
player_names (0001:26-27). An unparseable title cannot supply verified values.
The proposed NEW-row fallback needs a defined representation of unknown identity,
not invented card facts. I am not disputing the owner's NEW-row ruling.

**Would settle:** a branch table for unique match / unknown / ambiguous /
unparseable, plus acceptance fixtures showing persisted rows and reported counts
for each. Demonstrate how a review resolution later attaches the sale without
duplicating history. If review means temporarily incomplete coverage, completion
must be reported as partial until resolved, with that interpretation explicitly
reconciled with the falsifier. For unknown required fields, document and test an
honest placeholder/raw-title convention or an additive schema solution.

## 4. Available monetary fields are not yet a defensible ledger mapping — strong

r01:3.4 already identifies TotalPrice's mixed components; I accept that evidence
without fetching it again. Two further local facts sharpen the problem:

- shipping_cents is explicitly “what shipping cost you” (0001:90). A buyer-paid
  shipping charge is not necessarily the seller's shipping expense. Subtracting
  ActualShippingCost from gross, then also recording it as this expense, cannot
  be justified just by similar field names. card_profit subtracts that column
  again (0001:97-109).
- r01's observed sales are EUR, while the owner's tool convention says dollars
  (brief:18). sales stores integer cents with no currency column (0001:82-93).
  EUR 10 and USD 10 are not the same amount merely because both become 1000.
  This is an unresolved currency contract, not evidence that conversion is always
  required; the app's intended ledger currency needs establishing first.

**Would settle:** explicit ledger currency and gross/item-revenue/expense rules,
with sanitized expected results for normal and Best Offer sales, buyer shipping,
tax and a combined order. Reconcile amounts at transaction and order level without
duplicating shared charges. Demonstrate exact decimal-to-integer conversion and
handling of a different currency. If SoldList cannot provide a required component,
show the permitted supplemental source or explicitly unknown representation;
zero must not silently mean “we did not retrieve the fee.”

## 5. “Everything eBay still has” exceeds the evidence — moderate

r01:3.1 documents the 60-day SoldList and 90-day GetOrders limits. Its conclusion
then substitutes “everything eBay still RETURNS” for the owner's “everything eBay
still has, no date limit.” The substitution may be a sensible achievable scope,
but is not itself evidence that the original ruling was met. Nor does one page
with totals reported as 31-33 prove exhaustive ingestion: r01 reports that
variation without a reconciliation of pagination, transaction counts or timing.

**Would settle:** explicit adjudication of the achievable backfill boundary and
an import report showing requested coverage, actual earliest/latest sale, pages,
transaction count, quantity count and unresolved count. A multi-page sanitized
fixture must show no omitted or duplicated lines. Any claim of older complete
history needs an actual supported historical source, such as an owner-provided
export, reconciled with API overlaps. Do not infer older sales exist or do not
exist from the limited sample.

## 6. Date handling is unspecified, but r01's example is wrong — weak

sold_at is a date, so selecting UTC versus the owner's local sale day is a real
edge decision. However, r01:3.9 says 22:49Z becomes the next day in CET: it is
23:49 CET on the same day. That example cannot support the alleged discrepancy.
This does not undermine r01's substantive API or matching evidence.

**Would settle:** a documented UTC/local convention and boundary fixtures, e.g.
23:30Z in winter and 22:30Z in summer if Europe/Berlin is the chosen zone.

## Requested adjudication

Do not equate proven read access with a built or verified import. Preserve the
owner's unknown-card creation requirement, but require transaction/copy identity,
non-guessing match semantics, a resolved review branch, and a defensible currency
and amount mapping. These are correctness conditions for this feature, not new
marketplace features. The history-window point is a scope decision; the date point
is minor. I have not established technical impossibility, and I do not claim it.
The present evidence establishes a viable source and an incomplete correctness
contract, not that every sold item already becomes the right sold inventory row.
