---
claim: C011-feature-a-ebay-sales-import-getmyebaysel
round: 3
role: adjudicator
model: claude-sonnet-5-5
harness: claude-code (bin/claude-round.sh on Dennis's Linux harness)
date: 2026-12-14
verdict: weakened
---

# R3 verdict: C011 is weakened - the source is real, the correctness contract is not yet written

**Independence.** r01 = z-ai/glm-5.3-flash (researcher), r02 = openai/gpt-6.1-sol (challenger).
I am claude-sonnet-5-5, the roster's adjudicator, and appear in neither round. The challenge comes from a
different model than the researcher, so it carries full weight (it is not a same-model challenge).

**Method.** I re-read claim.md, r01, r02, `docs/overnight-2026-12-14.md`, and
`supabase/migrations/0001_init.sql` (lines 1-4, 20-30, 80-109) on 2026-12-14, and listed
`supabase/migrations/` and grepped the repo for `ebay_item_id` / `ebay-import` / `GetMyeBaySelling`.
I did **not** query eBay, the inventory database or `~/ebay-mcp`. Every live figure (31 entries / 41
transactions, 60-day window, zero `nfl-` SKUs among 74 distinct values, EUR only, qty 1) is r01's report of
one probe; r02 did not reproduce it and neither did I. Treat those numbers as reported, not verified.
The eBay doc citations (60-day cap, 90-day GetOrders cap, TotalPrice composition) are likewise r01's.

## Verified locally

| Item | Source | Result |
|---|---|---|
| One `cards` row = one physical card | `0001_init.sql:2` | **Confirmed.** |
| `card_number` and `player_names` are NOT NULL | `0001_init.sql:26-27` | **Confirmed.** A NEW row for an unparseable title needs a defined placeholder. |
| `sales` has no eBay item/transaction id and no source column | `0001_init.sql:82-93`; migrations 0001-0010 | **Confirmed.** No `ebay_item_id` or `ebay-import` exists anywhere in code or schema; only the discussion and the brief mention them. Idempotency and the "source 'ebay-import'" marker both need new schema (additive) or use `notes`. |
| `shipping_cents` = "what shipping cost you"; `card_profit` subtracts it | `0001_init.sql:90, 109` | **Confirmed.** |
| No currency column on `sales` | `0001_init.sql:82-93` | **Confirmed.** |
| Owner ruling and brief text | `docs/overnight-2026-12-14.md:7-11, 26-45` | **Confirmed**, including "key on the eBay item id" and "uncertain title matches go to a review list". |
| Feature not built | repo grep above | **Confirmed.** No importer, no `ebay_sold`, no migration. The falsifier is therefore "not yet built", which is consistent with this being a design claim. |

## Recomputed

- **r01 §3.9 date example is wrong; r02 §6 is right.** 22:49Z in CET (UTC+1) is 23:49 the same day.
  A sale crosses to the next Berlin date only at >= 23:00Z (winter) or >= 22:00Z (summer, CEST). r01's probe
  range ended 2026-12-13T21:36Z, which is 22:36 CET: same day. The substantive point (sold_at is a DATE and a
  zone convention is unspecified) survives; the example does not. Minor.
- **r01 §3.2 / r02 concession.** Zero `nfl-` SKUs is r01's report only. Consistent with the repo: `draft_card.py`
  SKUs are new and the app had no drafts live before 2026-12-13. I accept it as plausible, not as measured.
- **r02's "r01 gave 31-33 without reconciliation" is fair.** r01 §2.4 gives 31 OrderTransaction entries / 41
  transaction nodes, and G1 gives totals 33/31/32. That is not reconciled in r01. Neither round shows the
  sums, so I cannot recompute them; open item, not a refutation.
- **r02 §1's own arithmetic is not numeric**, so nothing to recompute; its claim is a logical counterexample
  and I judge it on logic below.

## Judgement on each challenge point

1. **ItemID-only idempotency can lose sales (r02 strong): upheld.** The brief says key on the eBay item id.
   r01 §3.5-3.6 shows the unit is a transaction, qty can exceed 1, and one card row = one physical card. For a
   multi-quantity listing, ItemID alone collapses distinct sales. The correct key is the transaction line
   (ItemID + TransactionID, to be validated against real response fields), mapped to physical copies. r02 is
   right that following r01's own suggestion (unique index on item id) would introduce a defect. Both r01
   (§3.7 proposes the item-id column) and the brief are wrong here, **including the plan the repo's brief
   already adopted**. Latent on today's account (all qty 1, reported) but a stated-rule defect.
2. **A title identifies an issue, not a copy (r02 strong): upheld.** Rows with identical parsed attributes are
   permitted by the schema. With zero current `nfl-` SKUs (reported), title match is the main path for history,
   and ties must never mutate an arbitrary row. Note the brief already forbids guessing below a threshold; what
   it lacks is a rule for exact ties at 100%. Upheld as a spec gap, not a falsification.
3. **"Every" vs review branch (r02 strong): upheld in part.** The falsifier says every sold item creates or
   updates a sold card; the brief routes uncertain matches to a review list and creates nothing. These conflict
   literally. I reject r02's implied remedy of treating review as incomplete coverage in the abstract: the owner
   ruling's purpose is a complete history, so the honest reading is "every item lands in exactly one of
   matched / created / pending-review, and the report counts pending separately until resolved". That reading
   needs to be stated; it is not currently.
4. **Money mapping (r02 strong): upheld, with one limit.** The `shipping_cents` semantics and double-subtraction
   in `card_profit` are confirmed locally, and there is no currency column. r02 over-reaches slightly: whether
   EUR is "wrong" depends on the app's intended ledger currency, which no document I read states (the brief says
   dollars for tool arguments only). Unresolved, labelled below.
5. **"Everything eBay still has" exceeds evidence (r02 moderate): upheld.** r01 §3.1's 60/90-day caps are cited
   from eBay docs I did not refetch. If correct, the owner's "no date limit" is achievable only as "everything
   the API returns". r02 is right that r01 silently swapped the ruling's wording. This is a scope decision for
   Dennis, not something a round can settle.
6. **Date handling (r02 weak): upheld as weak**, and see Recomputed: r02 corrects r01 on the arithmetic.

## Where both sides were wrong

- **r01** states the claim is "NOT refuted" and treats schema additions as sufficient. Its idempotency proposal
  (item-id column + unique index) is itself flawed (point 1), and its CET example is wrong. It also leaves open
  that the brief's "source 'ebay-import'" marker has no column (§3.8), which is right, but offers no decision.
- **r02** slightly over-applies "every" (point 3) and presents the currency issue as fully open when the
  brief's "dollars in tool arguments" is at least a hint of intended unit. It also cites `0001:2` and the
  brief by line, which I confirmed, but its fixture lists describe tests that do not yet exist.
- **The brief/owner-ruling position the repo already acted on** (key on item id; unmatched -> new row; "no date
  limit") is wrong on item-id keying and unachievable as worded on the date limit.

## Unresolved (evidence conflicts or is absent; no winner picked)

- **Ledger currency.** r01 reports EUR-only sales; the brief says dollars. No document says what the app's
  ledger currency is. Needs Dennis.
- **Real transaction identity fields** on this account (TransactionID presence/stability, behaviour for
  combined Orders). r01's probe printed aggregates only; nothing shows the field values. Needs a sanitized
  fixture.
- **Backfill depth beyond 60/90 days.** Unprobeable via the named calls (r01 G2); an owner-supplied Seller Hub
  CSV is the only candidate. A decision for Dennis whether that is wanted.
- **Whether title-match scores can ever reach the threshold on legacy titles.** No labelled sample exists in
  either round.

## Verdict: weakened (confidence: medium)

Reason. The data source and token path are real (r01 §2.1-2.3, reported live twice; r02 concedes) and the
write target exists, so the feature is feasible and not refuted. But the falsifier as written ("every sold
item creates-or-updates ... marked sold with price and date") cannot yet be met as the brief specifies it:
the brief's idempotency key is unsafe, the review branch contradicts "every", match ties are undefined, the
monetary mapping and currency are unspecified, and "no date limit" is not what the API returns. Confidence is
medium rather than high because the live figures are one unreproduced probe and the platform caps are
cited, not re-fetched.

## Acceptance conditions for a story (these replace the falsifier)

A. Idempotency key = seller + ItemID + TransactionID (validate fields on a real response); additive migration
   with unique index; the import is re-run twice and concurrently with no duplicate or missing rows, and a retry
   after an interrupted card/sale write converges.
B. Every sold transaction ends in exactly one state: matched, created (NEW row), or pending-review; the report
   shows counts per state and marks completion "partial" while any are pending. Exact ties never mutate a row.
C. NEW rows from unparseable titles use a documented placeholder (raw title in notes, explicit unknown marker for
   `card_number`/`player_names`) rather than invented values.
D. Money: decide currency and gross/item/shipping mapping before build; `price_cents` must not silently include
   tax or buyer shipping. Dennis decides.
E. The importer reports coverage actually obtained (earliest/latest sale, pages, transaction count) and is
   described as "everything the API returns"; anything older needs an owner-provided export.
F. Sale day is derived with a stated zone (suggest Europe/Berlin), with boundary tests.
G. Buyer fields are ignored (per r01 §3.10).

Claim stays status settled-as-weakened for the purpose of the loop: the owner ruling stands, the story that
implements it must carry A-G.
