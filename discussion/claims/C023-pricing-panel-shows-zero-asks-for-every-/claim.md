---
id: C023
title: Pricing panel shows zero asks for every card: the C016 parse artifact was never fixed
status: open
verdict: open
round: 0
confidence: unknown
falsifier: falsifier: live probe 18 Dec - the cc-mcp answers real eBay hits (110/35/227 for the Mendoza RVA-FM queries) while the app's pricing panel answers 'no active listings found'; root cause: lib/priceCore.ts callCc reads structuredContent FIRST and cc_mcp_server.py:925 returns only {tool, truncated} for ebay_search, so normalizeComps receives a non-array and returns [] on EVERY tier (the C016 fix commit 7dc5156 only stopped caching the zero, the parse itself stayed broken; tests stub the MCP with proper arrays, so the suite stayed green while live was broken). Fixed on the cc-mcp side (collectingcards a13a4e0): ebay_search now carries structuredContent.items. If the pricing panel still shows zero asks after this change with hits on the market, the claim stays open.
decides: []
opened: 2026-12-18
---

## Claim

Pricing panel shows zero asks for every card: the C016 parse artifact was never fixed

## Why it matters

TODO - which decision depends on this.

## Falsifier

falsifier: live probe 18 Dec - the cc-mcp answers real eBay hits (110/35/227 for the Mendoza RVA-FM queries) while the app's pricing panel answers 'no active listings found'; root cause: lib/priceCore.ts callCc reads structuredContent FIRST and cc_mcp_server.py:925 returns only {tool, truncated} for ebay_search, so normalizeComps receives a non-array and returns [] on EVERY tier (the C016 fix commit 7dc5156 only stopped caching the zero, the parse itself stayed broken; tests stub the MCP with proper arrays, so the suite stayed green while live was broken). Fixed on the cc-mcp side (collectingcards a13a4e0): ebay_search now carries structuredContent.items. If the pricing panel still shows zero asks after this change with hits on the market, the claim stays open.

## Resolution at filing (18 Dec, harness)

- Fixed on the cc-mcp side (the harness's own service, no app deploy needed):
  ebay_search now returns structuredContent.items ({title, price USD, url}).
  Service restarted, live-probed through the funnel: 5 items with prices for
  the Mendoza query. collectingcards commit a13a4e0.
- The app's callCc/normalizeComps read structuredContent as-is - no app change
  needed. compsGate's never-cache-a-zero guard (C016) stays as the second wall.
- Lesson filed: a stubbed-MCP test suite cannot see a parse-to-empty on the
  live tool shape; the contract test must assert the REAL tool's reply shape.
