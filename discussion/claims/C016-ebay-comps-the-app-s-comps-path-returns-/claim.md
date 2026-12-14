---
id: C016
title: eBay comps: the app's comps path returns zero asks where cc-mcp answers hits
status: open
verdict: open
round: 0
confidence: unknown
falsifier: Fetching the card's comps from the app (research page or the card button) for the Mendoza #351 card returns 'no active listings' / 'eBay returned no asking prices', while a direct cc-mcp ebay_search through the funnel with the SAME query ('2026 Topps Topps Chrome Fernando Mendoza #351') answers '5 of 1178 hits' at the same time - so the zero is an app-path artifact (edge request shape, Vercel-to-funnel transport, cc-mcp rate limit, or the documented empty-body expired-token shape), never a real empty market.
decides: []
opened: 2026-12-14
---

## Claim

eBay comps: the app's comps path returns zero asks where cc-mcp answers hits

## Why it matters

TODO - which decision depends on this.

## Falsifier

Fetching the card's comps from the app (research page or the card button) for the Mendoza #351 card returns 'no active listings' / 'eBay returned no asking prices', while a direct cc-mcp ebay_search through the funnel with the SAME query ('2026 Topps Topps Chrome Fernando Mendoza #351') answers '5 of 1178 hits' at the same time - so the zero is an app-path artifact (edge request shape, Vercel-to-funnel transport, cc-mcp rate limit, or the documented empty-body expired-token shape), never a real empty market.

## Evidence at filing (14 Dec 2026, harness seat)

- Live probe through the funnel, cc-mcp `ebay_search`:
  - `2026 Topps Topps Chrome Fernando Mendoza #351` (the app's exact query, doubled "Topps" included): **5 of 1178 hits**, first rows are the exact card (True Green Refractor /99 $199.99, base rookie $5.15).
  - `2026 Topps Chrome Fernando Mendoza #351`: 5 of 1178 hits.
  - `Fernando Mendoza 2026`: 5 of 38588 hits.
- The cc data cutoff is same-day; the cc-mcp service is fresh.
- Conclusion at filing: the market is NOT empty; the app's zero is an artifact of its own path.
- Known shapes to check in the loop (from the platform docs): the cc-mcp rate limit (20 req/60 s per token - two button clicks in a minute trip it), the expired-token empty-body shape (Browse answers HTTP 200 with `{}`, no `total` key, and reads as "zero listings"), and Vercel-edge egress to the funnel.
- Falsifier stays: if the app's route answers with real comps for this card under the same conditions, the claim dies.
