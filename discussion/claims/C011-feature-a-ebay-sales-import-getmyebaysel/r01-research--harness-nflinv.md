---
claim: C011-feature-a-ebay-sales-import-getmyebaysel
round: 1
role: researcher
model: z-ai/glm-5.3-flash
harness: hermes (Ultron on Dennis's Linux harness)
date: 2026-12-14
---

# R1 research: eBay sales import via GetMyeBaySelling SoldList (IAF token)

Method: three evidence layers, all gathered 2026-12-14 (CET).
1. The repo at commit d946b65 on main (population = whole worktree; sample = the named
   files and lines below, read with grep/read on 2026-12-14).
2. eBay's own API documentation (developer.ebay.com), read 2026-12-14.
3. One read-only live probe of the account through the eBay MCP on the harness
   (127.0.0.1:8748, tool `ebay_trading_api`, call GetMyeBaySelling SoldList,
   DurationInDays=60, one page of 200) on 2026-12-14. Aggregate numbers only were
   printed; no buyer data, no titles, no tokens. The probe is reproducible with the
   same one call.

Every figure below carries date, population, sample size and source. Where evidence
does not exist I say so and stopped looking.

Interest flags up front: developer.ebay.com is first-party (eBay controls the system
the claim depends on; its constraint numbers are operational facts, its roadmap talk
is not evidence). docs/overnight-2026-12-14.md is the claim's sponsor (the owner's
own order). StackOverflow/community threads are third-party neutral and dated.

## 1. What the claim needs to be true

The claim is proven if all four legs hold (falsifier restated):
L1 a call returns the account's sold items (id, title, SKU, price, date);
L2 the token that call rides already exists and works, with no new OAuth scope;
L3 each sold item can be matched to a card (SKU nfl-<cardid> or title parse), and
   unmatched ones create NEW card rows (owner ruling 2026-12-13);
L4 the write lands as a card row marked sold + a sale row with price and date,
   idempotently.

## 2. Verified support (legs L1, L2, L4-partial)

| # | Fact | Population / sample | Source |
|---|---|---|---|
| 2.1 | The Trading API supports OAuth user tokens via the `X-EBAY-API-IAF-TOKEN` header; when used, `RequesterCredentials` must be omitted. "The traditional APIs do not use OAuth scopes." So GetMyeBaySelling via IAF needs NO scope list and NO new consent on the existing grant. | Trading API as documented, all calls | developer.ebay.com/devzone/xml/docs/Concepts/MakingACall.html and developer.ebay.com/develop/guides/authorization_guide_landing.html, read 2026-12-14 |
| 2.2 | The transport is not just documented, it is proven live on this account twice: repo comment records GetMyeBaySelling Ack=Success via IAF 2026-12-13, and my probe of 2026-12-14 returned Ack=Success again (population = this eBay account; sample = 2 calls). | this account, 2 calls | ~/ebay-mcp/ebay_mcp.py:272-284 (comment + _trading headers) and live probe 2026-12-14 |
| 2.3 | SoldList exists on the current GetMyeBaySelling (docs version 1489): include `SoldList.Include=true`; per-entry fields available are Transaction.Item (ItemID, Title, SKU when defined), Transaction.CreatedDate (sale timestamp), Transaction.QuantityPurchased, Transaction.TotalPrice, Transaction.ActualShippingCost/ActualHandlingCost (after checkout). | current Trading API reference | developer.ebay.com/devzone/xml/docs/reference/ebay/getmyebayselling.html; types/TransactionType.html; types/OrderTransactionType.html, read 2026-12-14 |
| 2.4 | Live sold data shape on this account (2026-12-14, one SoldList page, sample = 31 OrderTransaction entries / 41 transaction nodes returned; population = all sold line items within DurationInDays=60): all QuantityPurchased=1, currency EUR only, CreatedDate range 2026-12-06T21:49Z .. 2026-12-13T21:36Z, 5 of 31 entries are combined Orders (multiple transactions, one payment), PaginationResult totals 31-33. | this account, 60-day window, 1 page | live probe 2026-12-14 via 127.0.0.1:8748 tool ebay_trading_api |
| 2.5 | Rate headroom is ample: GetMyeBaySelling short-duration limit is 300 calls per 15 s per seller user ID (no appeal needed at this volume); an hourly sync is 1-2 pages per call. GetMyeBaySelling also caps at 25,000 items total. | all seller accounts | developer.ebay.com/devzone/xml/docs/reference/ebay/getmyebayselling.html, read 2026-12-14 |
| 2.6 | The SKU match key is real and deterministic in the repo: `sku = f"nfl-{str(card_id).replace('-','')[:20]}"` (draft_card.py:110). So a sold listing drafted by this app carries a SKU that is a pure prefix function of cards.id; matching is an exact prefix lookup, no fuzzy logic. | nfl-mcp code at ~ /harness/nfl-mcp/draft_card.py | file line 110, read 2026-12-14 |
| 2.7 | The write target exists: `sales` (card_id not null, price_cents int, sold_at date, channel enum incl 'ebay', fees_cents, shipping_cents) and `cards.status` enum has 'sold' (0001_init.sql:5, 82-93). A card "marked sold" = status update; price+date = the sales row. | migration 0001 as applied | supabase/migrations/0001_init.sql, read 2026-12-14 |
| 2.8 | The token infra the import needs already exists: `ebay_tokens` (0005) with an MCP read policy for role nfl_mcp (0010); the eBay MCP serves on 127.0.0.1:8748, loopback, bearer-gated (unauthenticated health probe returned 401 on 2026-12-14). | migrations 0005, 0010; harness ports | supabase/migrations/0005_ebay_tokens.sql, 0010_ebay_tokens_mcp_read.sql; `ss -ltnp` + curl 2026-12-14 |
| 2.9 | The app-side call pattern to copy exists: HARNESS_SCAN_URL + NFL_MCP_TOKEN env pattern in lib/scanHandler.ts:40-42,106; an eBay page (app/ebay/page.tsx) and Sales page (app/sales/page.tsx) already exist as hosts for a "Sync eBay sales" action. | app tree at d946b65 | lib/scanHandler.ts, app/ebay/page.tsx, app/sales/page.tsx, read 2026-12-14 |
| 2.10 | The owner ruling the unmatched branch rests on is recorded verbatim: "cards eBay says were sold that are NOT in the inventory are CREATED as new card rows, marked sold... Backfill: everything eBay still has, no date limit" (docs/overnight-2026-12-14.md, rulings 1, decided 2026-12-13). | the owner's order file | docs/overnight-2026-12-14.md lines 7-11, read 2026-12-14 |

## 3. Findings that weaken or reshape the claim (L3, backfill, price)

| # | Finding | Population / sample | Source |
|---|---|---|---|
| 3.1 | **The "no date limit" backfill is unreachable through the named API.** SoldList's only date control, DurationInDays, is capped at 60 days (Min 0, Max 60). eBay's own KB: "My eBay user interface shows upto 90 days sold/unsold items while in GetMyeBaySelling api call, the valid duration range is 1-60 for SoldList/UnsoldList." GetOrders is explicit: "This value cannot be set back more than 90 days in the past, as this call cannot retrieve sales older than 90 days old" (CreateTimeFrom/CreateTimeTo max window 90 days). So the API floor is ~60 days (SoldList) / 90 days (GetOrders), while the ruling says "everything eBay still has, no date limit". The ruling can only be satisfied as "everything eBay still RETURNS", not "everything eBay still has". This is a conflict between the ruling and the platform, not a build defect. | Trading API as documented; KB entry updated 2023-06-15 | getmyebayselling.html (DurationInDays Max: 60); developer.ebay.com/support/kb-article?KBid=1619; getorders.html, all read 2026-12-14 |
| 3.2 | The SKU match path matches NOTHING on today's data. Live probe 2026-12-14: 106 SKU elements, 74 distinct values across the 41 sold line items, ZERO matching `^nfl-[0-9a-f]{20}$`. The shapes are legacy manual SKUs (lengths 1-8, numeric or letter-pair forms). Consequence: for existing listings, title parsing is not the fallback, it is the only working match path; the nfl- SKU path only starts paying off for listings drafted after draft_from_card went live. | this account, 60-day sold window, 1 page, sample 41 line items | live probe 2026-12-14 |
| 3.3 | SKU is only returned if the listing has one (ItemType: "For GetItem, GetMyeBaySelling, and other 'Get' calls, the SKU value will only be returned if defined for the listing"). eBay also only guarantees SKU uniqueness across ACTIVE listings, not ended ones. So a sold item with no SKU, or a reused SKU on an ended listing, must fall through to title parsing; idempotency must key on the eBay item id (per the brief), never on SKU. | Trading API as documented | developer.ebay.com/devzone/xml/docs/Reference/ebay/types/ItemType.html, read 2026-12-14 |
| 3.4 | **"Sale price" is ambiguous in this call and the brief does not resolve it.** In GetMyeBaySelling, TransactionPrice (pure item price) is returned ONLY for Best-Offer sales; otherwise the field to read is Transaction.TotalPrice, which "includes the sale price of each line item, shipping and handling charges, additional services, sales tax, and any Buyer Protection fees". The sales table keeps price_cents, shipping_cents and fees_cents separate (0001_init.sql:82-93). If the import writes TotalPrice into price_cents, every imported sale silently includes shipping and tax in the gross price; ActualShippingCost/ActualHandlingCost exist to split part of that out, sales tax does not. The builder needs an explicit mapping rule (suggest: price = item portion, shipping_cents = ActualShippingCost, rest to fees/notes) or a ruling that gross is wanted. | Trading API as documented; this account (EUR only, sample 41) | types/TransactionType.html read 2026-12-14; probe 2026-12-14 |
| 3.5 | Sold entries are order line items, not listings: each OrderTransaction carries an Order [0..1] and/or a Transaction [0..1], and 5 of 31 probe entries were combined Orders. The import unit that "creates-or-updates a card row" must be the transaction (line item), or one combined order fans out into several card rows. The falsifier's "every sold item" should be pinned to transaction before build. | types/OrderTransactionType.html; probe sample 31/5 | docs read 2026-12-14; probe 2026-12-14 |
| 3.6 | Multi-quantity sales would be ONE transaction with QuantityPurchased>1 (TransactionType doc), i.e. one sold item representing N physical cards. All 41 probe transactions have QuantityPurchased=1, so this is latent on this account today, but the ruling "every sold item creates-or-updates a card row" (one row? N rows?) is undefined for it and for Feature-B lots (one listing, many cards; C012). | docs; this account sample 41 | types/TransactionType.html; probe 2026-12-14 |
| 3.7 | Idempotency has no home yet: no migration 0001 through 0010 adds an eBay item id to cards or sales, and sales has no unique key on (card_id, sold_at, price). listings.external_id holds the draft OFFER id (lib/ebayDraft.ts:201-233), not the sold item id; reusing it would blur two identities. The brief's "store it on the card or the sale row" therefore requires an additive migration (a nullable ebay_item_id/text column + unique index, 0011 series, RLS per repo rules). This is buildable, but it is new schema, not existing state. | all applied migrations; lib/ebayDraft.ts | supabase/migrations/*.sql, lib/ebayDraft.ts, read 2026-12-14 |
| 3.8 | The brief's sale row source marker "source 'ebay-import'" has no column to land in: sales has no source column in any migration. Either the marker rides sales.notes, or another additive column is needed. Same class of gap as 3.7, one decision covers both. | all applied migrations | supabase/migrations/*.sql, read 2026-12-14 |
| 3.9 | sold_at is a DATE while the API gives a UTC timestamp (probe range 2026-12-06T21:49Z..2026-12-13T21:36Z); the owner is in CET, so a 22:49Z sale lands on the next local day. Day-boundary consistency (which day a sale is filed under) is unspecified. Minor, but it will show up in the UI. | schema 0001; probe sample 41 | supabase/migrations/0001_init.sql; probe 2026-12-14 |
| 3.10 | Buyer PII flows in the response (Transaction.Buyer, shipping address containers per the docs). The app stores nothing about buyers today and should not start; the import must ignore those nodes. The brief already says "buyer note none" but the no-PII rule is worth stating as a build constraint, not an accident. | Trading API as documented | types/TransactionType.html, read 2026-12-14 |

## 4. Explicit gaps (searched, not found, stopped)

- G1 How far back SoldList reaches when DurationInDays is OMITTED is not documented
  anywhere I could find (call reference, KB, user guide). Measured result on this
  account 2026-12-14: the default window and DurationInDays=60 returned identical
  totals (33/31/32 entries), so on today's data the choice does not matter. That is
  one account on one day, not a documented guarantee.
- G2 The account's true sold-history depth (>60 days ago) is unknown and, via the two
  calls the claim names, unprobeable by construction (60/90-day caps). Any statement
  about backfill beyond 90 days is unverifiable from the API. An eBay CSV export from
  Seller Hub is the only local alternative; nobody has produced one.
- G3 No statement that GetMyeBaySelling or SoldList is deprecated or scheduled for
  removal was found; the call sits in the current docs (version 1489) and eBay
  re-affirms "we still fully support and maintain our traditional APIs" (oauth-trad-apis
  page, read 2026-12-14). If eBay announces a sunset later, this feature's data source
  dies with it; nothing in today's evidence suggests imminent risk.
- G4 No third-party (non-eBay) documentation of SoldList field behavior was found
  worth citing; everything usable came from eBay's own docs and KB plus my probe.

## 5. Bottom line for the falsifier

The mechanism is real and proven live (2.1-2.6): the existing IAF token reaches
SoldList with no new scope, and the sold entries carry item id, title, SKU-when-defined,
price, timestamp and quantity - everything a matcher needs.

The claim is NOT refuted, but three of its premises need correction before build:
(a) the backfill horizon is ~60 days via SoldList / 90 days via GetOrders, not "no
date limit" (3.1) - the owner ruling needs that reading or a CSV-based history import
becomes a separate decision; (b) today, matching is title-parse-first because zero
current sold listings carry the nfl- SKU (3.2), so the feature's accuracy stands or
falls on title parsing and its review-threshold, not on SKU; (c) "sale price" must be
pinned to a field choice (TotalPrice vs item price minus shipping) or the imported
P&L is silently wrong (3.4). The schema additions for idempotency (3.7) and the
source marker (3.8) are additive and within the repo's migration rules.
