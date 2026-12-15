# eBay integration: documented v1 limits and decisions (S21)

Hard-coded on purpose for v1. Change them in code, not by configuration, and re-run the condition check.

- **Marketplace**: `EBAY_US` only (`MARKETPLACE` in `lib/ebayDraft.ts`).
- **Currency**: offers are in USD. Stored prices are EUR cents; the draft converts at the daily reference rate
  (`lib/fx.ts`) and refuses when no rate is available.
- **Category**: single cards go to `261328` (Sports Trading Card Singles); lots use their own constant in `lib/lotDraft.ts`.
- **Conditions**: graded `2750` (LIKE_NEW) + grader/grade descriptors, ungraded `4000` (USED_VERY_GOOD) + card-condition
  descriptor. `lib/ebayConditions.ts` checks these against eBay's live condition policy; its live test
  (`lib/ebayConditions.test.ts`) runs when `EBAY_CLIENT_ID/SECRET/RUNAME` and `EBAY_ENV=sandbox` are set. Run it before
  the first real draft and whenever `CONDITION` changes.
- **Drafts only**: nothing here publishes a single-card offer. An offer found in any state other than UNPUBLISHED stops the
  draft before the inventory-item PUT.
- **Timeouts**: every eBay call is cut off after 12 s and one draft request after 50 s total (`withDeadline`), under the
  route's `maxDuration = 60`.
- **Rate limits** are per server instance (in memory): scan 20/min/user; comps MCP calls 5/min/user and 12/min in total
  (the football MCP allows 20/min per token), and a refresh within 60 s of the last fetch is answered from the cache.
- **Refresh token**: lives ~18 months. The eBay page warns 30 days before `refresh_expires_at`; `invalid_grant` means
  reconnect, a transient failure means retry and never asks for a reconnect.

## Account deletion (eBay marketplace notices)

On a verified notice the app deletes the user's eBay `listings` rows, sets `lots.ebay_sku/ebay_offer_id/ebay_item_id`
and `sales.ebay_item_id/ebay_transaction_id` to null, and finally deletes the `ebay_tokens` row (only when everything
else worked, so a retried notice can still find the owner). Cards, lots and sales themselves are the owner's own
inventory and bookkeeping and stay. **Owner scope decision (default, change if you disagree):** the eBay identifiers on
lots and sales are erased; amounts, dates and card links are kept.
A failed erase writes an `ebay_alerts` row (shown on the eBay page until dismissed) in addition to the log line.
