---
claim: C012-feature-b-lots-select-n-cards-list-as-on
round: 1
role: researcher
model: z-ai/glm-5.3-flash
harness: hermes (Ultron on Dennis's Linux harness)
date: 2026-12-14
---

# R1 research: Feature-B lots - select N cards, list as ONE eBay listing, lot sale marks every member card sold

Method: three evidence layers, all gathered 2026-12-14 (CET).
1. The repo at commit 3c33891 on main (population = the whole worktree; sample = the named
   files and lines below, read with grep/read on 2026-12-14). No app code, no migration and
   no database state was changed: every repo fact below is a read.
2. eBay's own documentation (developer.ebay.com) and eBay's public category tree
   (ebay.com / ebay.co.uk browse pages), read 2026-12-14.
3. Two unpublished-draft probes against the live eBay account through the eBay MCP
   (127.0.0.1:8748, tool `ebay_api`, 2026-12-14 04:00-04:10 CET): one inventory item and one
   UNPUBLISHED offer shaped exactly like the brief's `ebay_draft_lot` output, then deleted.
   Unpublished drafts are allowed by the owner's standing rule (docs/overnight-2026-12-14.md,
   "Cost rails": "Creating drafts is allowed (unpublished, honest objects)... delete every
   test object after"). No offer was ever published; no buyer data and no token was printed;
   both probe objects are verified gone (404/204 read-back, see 2.5).

Every figure below carries date, population, sample size and source. Interest flags up front:
developer.ebay.com and the ebay.com category pages are first-party (eBay controls the platform
the claim depends on - its constraint numbers are operational facts, its marketing is not).
docs/overnight-2026-12-14.md is the claim's sponsor (the owner's own order). The live-probe
numbers are eBay's answers to my own calls, third-party to nobody. No source with a commercial
interest in the answer was found beyond eBay itself.

## 1. What the claim needs to be true

The claim is proven if all four legs hold (falsifier restated):
L1 the UI can turn a multi-card selection into ONE eBay listing (one offer) with a fitting
   headline and description;
L2 that listing is publishable on eBay without the platform refusing the shape (one listing,
   many distinct cards is a shape eBay hosts);
L3 a lot's sale marks ALL member cards sold;
L4 while the lot is live the member cards are held in a lot state (the falsifier says
   "in_lot") and cannot be listed individually.

## 2. Verified support

| # | Fact | Population / sample | Source |
|---|---|---|---|
| 2.1 | The UI seed for L1 already exists: the inventory page keeps a multi-select (`selected` Set<string>, row checkboxes at app/page.tsx:194, bulk action bar at :161-168 that already turns a selection into status writes via `bulkStatus`, app/page.tsx:83-89). A "List as a lot" button is a new consumer of the same selection state, not a new UI mechanism. | app tree at 3c33891 | app/page.tsx lines 34, 83-96, 161-168, 194, read 2026-12-14 |
| 2.2 | The single-card draft pipeline exists end to end and is the shape a lot reuses: one inventory item (PUT /sell/inventory/v1/inventory_item/<sku>) + one unpublished offer (POST /sell/inventory/v1/offer) + publish (lib/ebayDraft.ts:196-237; MCP side ~/harness/nfl-mcp/draft_card.py:89-151). A lot differs only in payload content (multi-card title/description, lot SKU, Lots category) and in the database rows around it. | repo + MCP code | lib/ebayDraft.ts, draft_card.py, read 2026-12-14 |
| 2.3 | Live probe (2026-12-14, this eBay account, 1 call): eBay accepted a lot-shaped inventory item - title "Lot of 3: Test Player A, Test Player B, Test Player C - Flagship 2026" (66 chars), HTML description listing all three member cards, condition USED_VERY_GOOD - HTTP 204. | this account, 1 PUT | live probe 2026-12-14 via 127.0.0.1:8748 ebay_api, createOrReplaceInventoryItem |
| 2.4 | Live probe (2026-12-14, this account, 1 call): eBay accepted an UNPUBLISHED offer for that lot item in category 261329 (Sports Trading Card Lots) with format FIXED_PRICE - HTTP 201 with offerId 411869950011. So the platform does not refuse the one-listing-many-cards shape; L2 holds at draft level. | this account, 1 POST | live probe 2026-12-14 |
| 2.5 | Cleanup verified: the probe inventory item DELETE returned 204; a read-back of offer 411869950011 now returns 404 "This Offer is not available" (GET 2026-12-14). Note the offer was NOT deleted by an explicit call (the probe's cleanup missed it, see 4.2); after the inventory item was deleted the offer became unavailable - consistent with the offer dying with its item, but that cascade is not documented by eBay. Net state: no probe objects remain. | this account, 2 DELETE + 2 GET | live probe 2026-12-14 |
| 2.6 | The Lots category is real and separate from the Singles category the app hardcodes today: eBay's US browse tree shows "Card Lots" = 261329 next to "Single Cards" = 261328; the UK tree shows "Trading Card Lots" 261329 as well. The app and MCP hardcode 261328 ("Sports Trading Card Singles") in two places. | eBay US + UK category trees | ebay.com/b/Sports-Trading-Card-Lots/261329 and ebay.co.uk category sidebar (261329), read 2026-12-14; lib/ebayDraft.ts:10 and draft_card.py:24 (both 261328) |
| 2.7 | Title and description limits are no obstacle at the sizes the brief describes: listing title max 80 characters (Trading API Item.Title; Inventory API product.title Max Length 80); listing description max 500,000 characters including HTML on the Inventory API path (mobile summary is 800 chars, an eBay presentation note, not a data limit). A 7-card lot description fits with orders of magnitude to spare; the TITLE does not (see 3.2). | all eBay listings | developer.ebay.com/api-docs/user-guides/static/trading-user-guide/listing-title.html; developer.ebay.com/api-docs/sell/inventory/types/slr:EbayOfferDetailsWithKeys (Max length: 500000), read 2026-12-14 |
| 2.8 | The write target for the sold cascade (L3) exists except for the lot tables themselves: `cards.status` enum has 'sold' and `sales` takes one row per card (card_id not null, price_cents, sold_at) - 0001_init.sql:3, 40-42, 79-93. "Every member card gets status sold + a sale row" is representable today: N updates + N sale rows. What is missing is the lot grouping itself (4.1). | migration 0001 as applied | supabase/migrations/0001_init.sql, read 2026-12-14 |
| 2.9 | The "or the sold-import of feature A recognizes a lot's SKU" path rides the GetMyeBaySelling SoldList, which returns each listing's SKU (C011 r1 finding 2.3, verified 2026-12-13/14). A lot listing carries exactly one SKU, so a lot-prefixed SKU is a deterministic key from a sold entry back to the lot row. | Trading API as documented; this account | C011 r01 section 2 (2.3); draft_card.py:110 (sku convention) |
| 2.10 | The per-card price split the brief specifies (lot price / member count "unless overridden") lands in an integer-cents column; the remainder handling (e.g. an odd total split across the members) is pure logic with a testable rule, matching the repo's money rule (integer cents in lib/). | repo convention | AGENTS.md "Money is always integer cents"; 0001_init.sql:85 |

## 3. Findings that weaken or reshape the claim

| # | Finding | Population / sample | Source |
|---|---|---|---|
| 3.1 | **No lot state of any kind exists yet.** Neither `lots` nor `lot_cards` tables, no `lot_id` column on cards, and no 'in_lot' value in the `card_status` enum ('in_stock','listed','sold','personal', 0001_init.sql:3) exist in any applied migration 0001 through 0010. Nothing named lot exists anywhere in lib/ or app/. The feature is entirely unstarted; the falsifier can only be tested against a build, and no build exists. | all 10 applied migrations; whole app tree at 3c33891 | supabase/migrations/*.sql; grep for lot/lots across lib app, 2026-12-14 |
| 3.2 | **The brief's title format overflows the 80-char cap and the existing code truncates silently.** draft_card.py:97 truncates any title with [:80] and lib/ebayDraft.ts relies on eBay's cap the same way. "Lot of N: <player1>, <player2>... - <set>" with several long names (the brief's own example is 7 cards) will be cut mid-list. A lot title needs its own builder (e.g. "Lot of 7 NFL cards - <headline players>" under 80) or the headline the falsifier asks for ("a fitting headline") is silently mangled. | lot title format as specified in the brief | docs/overnight-2026-12-14.md lines 59-64; draft_card.py:97; eBay 80-char cap (2.7); measured: the probe's 3-player title was 66 chars, ~11 per player, so 7 players + set name exceeds 80 |
| 3.3 | **The falsifier's "in_lot" wording and the brief's schema disagree on the mechanism.** The owner ruling says member cards are "marked in_lot" (overnight-2026-12-14.md lines 14-15); the brief's own schema instead keeps the card's status and sets a `lot_id` column, with the listing UI refusing individual drafts for cards with an active lot (lines 52-54). Both are buildable (adding an enum value is `ALTER TYPE ... ADD VALUE`, additive), but they are different designs: an 'in_lot' status removes the card from the default "active" filter (app/page.tsx:55-56 filters status in_stock/listed), a lot_id column does not. The builder needs one decision; the falsifier reads like the status variant, the brief like the column variant. | the ruling + the brief | docs/overnight-2026-12-14.md lines 12-15 vs 49-56; app/page.tsx:55-56 |
| 3.4 | **The refusal gate for individual drafts (L4) must be server-side to mean anything.** Today draftCard (lib/ebayDraft.ts:196-237) checks only the card's own state; a card mid-lot must be refused there AND in the MCP's draft_from_card, or a parallel path (bulkStatus already writes any status straight to the DB from the UI, app/page.tsx:83-89) silently un-lots a card. The brief says "the listing UI must refuse", which alone leaves the MCP path open. | app + MCP draft paths as built | lib/ebayDraft.ts:196-237; draft_card.py:89-151; app/page.tsx:83-89 |
| 3.5 | **Two SKU conventions already diverge, and the lot needs a third decision.** The MCP drafts `nfl-<20 chars>` (draft_card.py:110); the app drafts `skuFor` = 50-char alphanumeric, no prefix (lib/ebayDraft.ts:57). Feature A's sold-import is supposed to recognize a lot's SKU; until one convention wins and a lot prefix (e.g. `lot-`) is fixed, the lot sold-import key does not exist. SKU max length is 50 (Inventory API). | repo + MCP code | lib/ebayDraft.ts:57; draft_card.py:110; both read 2026-12-14 |
| 3.6 | **Currency/marketplace is a live landmine for the lot price.** The probe's offer with EUR on EBAY_US was refused (HTTP 400, "The Invalid currency for channel value is invalid", 2026-12-14); USD on EBAY_US was accepted (201). Both existing builders hardcode EBAY_US + USD (lib/ebayDraft.ts:10-11,121; draft_card.py:25,141), while every real sale on this account so far is EUR (C011 r1 finding 2.4: 31/31 sold entries EUR, 2026-12-14). The lot's price the owner types must be converted the same way the singles path does, or the lot is silently priced in the wrong currency's scale. | this account, 1 refused + 1 accepted offer; all 41 C011 probe transactions | live probe 2026-12-14; C011 r01 section 2.4 |
| 3.7 | The mixed-condition rule the brief sets (use UNGRADED unless ALL members are graded by the same grader) is reusable as-is: conditionFor in lib/ebayDraft.ts:33-55 and _condition_for in draft_card.py:43 take a single card's grader/grade; a lot is the reduce of that function over the members. Pure logic, testable, no new eBay knowledge needed. | repo code | lib/ebayDraft.ts:33-55; draft_card.py:43-49 |
| 3.8 | The sold cascade via feature A has an untested dependency: it needs feature A's import to run and match the lot SKU. Feature A is not built (C011 r1 was research; the app has no eBay import path as of 3c33891). Until it exists, `ebay_mark_lot_sold(lot_id, price?)` is the only sale path for a lot, so the falsifier's "lot sale marks all members sold" is testable only through the manual button first. | app tree at 3c33891 | grep for import/sync in lib app, 2026-12-14; docs/overnight-2026-12-14.md lines 66-67 |

## 4. Explicit gaps (searched, not found, stopped)

- G1 No prior rounds on C012: the claim directory had only claim.md before this file; no
  earlier model position exists to build on or contradict.
- G2 Why the offer 411869950011 became unavailable (404 on read-back) after its inventory
  item was deleted - whether eBay cascades offer deletion with item deletion or the offer
  expired - is not documented anywhere I could find in eBay's Inventory API docs. I stopped
  after the 404 confirmed the account was clean; the distinction matters only if someone
  later deletes inventory items under live lots, which the build should never do anyway.
- G3 No evidence either way on whether eBay's search ranks Lots-category listings well for
  the players in the lot (findability of a lot listing vs 7 singles). That is a commercial
  question about eBay's marketplace, not a buildable fact; nobody in the repo claims it
  either way, and I did not test it.
- G4 No eBay policy page that prohibits or restricts "lot" listings of distinct cards was
  found; the dedicated Lots category (2.6) and tens of millions of live football-card lot
  listings are the opposite signal. I did not find (and did not look further for) a policy
  on lot CONTENT rules beyond the general listing policies.

## 5. Bottom line for the falsifier

Nothing refutes the claim, and the two platform legs are proven live on this account
(2.3, 2.4): eBay accepts a lot-shaped inventory item and an unpublished fixed-price offer in
the real Lots category (261329) with a multi-card headline and description. The UI leg has its
seed in the existing multi-select (2.1), and the sold cascade (L3) is plain database work on
tables that exist (2.8) plus a lot grouping that must be added (3.1).

Four corrections are needed before build, none fatal: (a) the lot title needs its own
builder because the brief's format overflows the 80-char cap and the current code truncates
silently (3.2); (b) the "in_lot" mechanism needs one decision - status value or lot_id column
- because the ruling and the brief point at different designs with different UI effects (3.3);
(c) the individual-draft refusal must sit in both the app and the MCP paths to make L4 real
(3.4); (d) one SKU convention and a lot prefix must be fixed for feature A to ever auto-close
a lot (3.5), and the currency handling must be decided deliberately since the account sells
in EUR but drafts in USD (3.6). Until a builder implements it, the feature is not built; the
evidence says it can be.
