---
claim: C016-ebay-comps-the-app-s-comps-path-returns-
round: 1
role: researcher
model: z-ai/glm-5.3-flash
harness: hermes (Ultron on Dennis's Linux harness)
date: 2026-12-15
---

# R1 research: eBay comps - the app's comps path returns zero asks where cc-mcp answers hits

Method: three evidence layers, all gathered 2026-12-15 (CET, probe at 04:01).
1. The repo at commit 71914ee on main (population = whole worktree; sample = the named files
   and lines below, read 2026-12-15). No app code, no database state and no service was
   changed: every repo fact below is a read. The discussion-loop Supabase rule was kept -
   no credentials used, no database touched.
2. One live probe of the cc-mcp through the funnel (POST
   https://dennis.taila812b8.ts.net/cc/mcp, JSON-RPC tools/call, tool ebay_search, the
   claim's exact query "2026 Topps Topps Chrome Fernando Mendoza #351", limit 3 - the exact
   request shape of app/api/cards/[id]/comps/route.ts:27, 2026-12-15 04:01 CET, HTTP 200 in
   1.39 s, 690 bytes). Token read from the harness env var CC_MCP_TOKEN (name only; the
   value never appeared in any output). One unauthenticated control probe on the same URL
   answered HTTP 401 {"error": "unauthorized"} (2026-12-15 04:00), which also confirms the
   funnel endpoint is reachable from this host without a tunnel.
3. A parse replication against the captured probe body using the repo's own
   normalizeComps (imported from lib/values.ts with node v26.7.0 type stripping,
   2026-12-15 04:02) plus the route's two extraction expressions copied verbatim.

Every figure below carries date, population, sample size and source. Interest flags up
front: the cc-mcp (~/collectingcards/cc_mcp_server.py) is the owner's own service - it is
the claim's sponsor-side system, not a neutral third party, but it is also the system the
claim accuses, and the probe answers are its verbatim output. eBay's marketplace numbers
are eBay's answers to my own calls. No commercial third party is involved anywhere.

## 1. What the claim needs to be true

Falsifier restated as legs:
L1 the cc-mcp answers real hits for the claim's exact query (the market is not empty);
L2 the app's comps path (research page or card button) returns the zero / no-listings
   messages for the same card;
L3 the zero is an artifact of the app path, not the market - a candidate mechanism in
   one of: edge request shape, Vercel-to-funnel transport, cc-mcp rate limit, the
   "empty-body expired-token" shape, or any other step between route and parse.

## 2. Verified support

| # | Fact | Population / sample | Source |
|---|---|---|---|
| 2.1 | L1 CONFIRMED LIVE: the funnel answered the claim's exact query with "eBay EBAY_US '2026 Topps Topps Chrome Fernando Mendoza #351': 3 of 1191 hits" and three real listings (Neon Burst 2.99 USD +2.00 ship; Green Pulsar /99 RC 299.99 USD; graded PTA 10 59.99 USD +6.99 ship), marked "(live listings only - sold comps require Marketplace Insights access)". | eBay EBAY_US live listings for that query, 2026-12-15 04:01 CET, 1 call | live probe through the funnel, /tmp/cc_probe_funnel.json (verbatim body captured, 690 B) |
| 2.2 | The cc-mcp tool contract is BY DESIGN text-only for ebay_search: the server returns {"content": [{"type": "text", "text": <formatted>}], "structuredContent": {"tool": name, "truncated": cut}} - structuredContent never carries the listings for this tool. | all ebay_search answers from cc-mcp | ~/collectingcards/cc_mcp_server.py:922-926, read 2026-12-15 |
| 2.3 | THE ARTIFACT, PROVEN WITH THE REPO'S OWN CODE: the app route takes `rpc?.result?.structuredContent ?? JSON.parse(rpc?.result?.content?.[0]?.text ?? "null")` and then `content?.items ?? content?.results`. Fed the captured 200 body: structuredContent is {"tool":"ebay_search","truncated":false} (truthy, so the text fallback never runs), it is not an array and has no items/results keys, so the value fed to normalizeComps is undefined. The repo's own lib/values.ts normalizeComps(undefined) returns []. The fallback branch would also fail: JSON.parse on the text throws "Unexpected token 'e', \"eBay EBAY_\"... is not valid JSON" (the text is prose, not JSON). So a SUCCESSFUL 3-hit MCP answer parses to ZERO comps, both branches. | the captured probe body + repo code, 1 replication, 2026-12-15 04:02 | node v26.7.0 run importing lib/values.ts; app/api/cards/[id]/comps/route.ts:34-37; app/api/cards/[id]/price/route.ts:44-47; lib/values.ts:44-59 |
| 2.4 | The zero then propagates exactly into the two observed messages: the comps route upserts the empty array into ebay_comps_cache and answers status "fetched" with comps [] (comps/route.ts:63-67); the research page renders "No active listings found." for a fetched/cached result with empty comps (app/cards/[id]/research/page.tsx:82-84); the price route walks all three ladder tiers, gets [] from each, and answers 404 "eBay returned no asking prices, not even for the relaxed searches..." (price/route.ts:73-90). Both claim-quoted messages are reachable from a parse-to-empty of a successful MCP answer. | repo code paths | file:line above, read 2026-12-15 |
| 2.5 | The message pattern itself selects this mechanism over the transport and env alternatives: an unreachable MCP or unset CC_MCP_URL makes the comps route answer status "unavailable" (comps/route.ts:68-69), and the research page then shows the ERROR text, not "No active listings found." (research/page.tsx:82-84); the price route answers 502 "The eBay search is not reachable right now: ..." (price/route.ts:77-78). Only a successful MCP call that parses to empty produces the claim's observed messages. | repo code paths | file:line above, read 2026-12-15 |
| 2.6 | The rate-limit leg is NOT the live cause: the cc-mcp rate limiter is 20 requests/60 s per token, answering 429 beyond (cc_mcp_server.py:11, 55-56, 1026). A 429 would surface as "MCP answered 429" via the routes' `if (!res.ok)` (comps/route.ts:31) - the "unavailable" shape of 2.5, not the observed zero. My probes stayed far under the cap (2 calls total). | cc-mcp rate config; 2 probe calls | cc_mcp_server.py:11,55-56,1026; probes 2026-12-15 |
| 2.7 | A second, independent zero-path exists in the same parse step and would ALSO have produced the observed zero on 2026-12-14: the price route's ladder queries (limit 20, price/route.ts:38) hit the identical extraction/normalizeComps code, so even a full-ladder success parses to empty. The claim's zero is not query-shape-dependent. | repo code | price/route.ts:38,44-47,73-86, read 2026-12-15 |

## 3. Findings that weaken or reshape the claim

| # | Finding | Population / sample | Source |
|---|---|---|---|
| 3.1 | The claim's mechanism list is now answered and one candidate is superseded: edge request shape - excluded, the funnel accepted the route's verbatim request body (2.1); Vercel-to-funnel transport - cannot be the observed zero, because a transport failure produces the "unavailable"/502 shapes, not the observed messages (2.5), and transport from outside Vercel is proven working (2.1); cc-mcp rate limit - excluded for the observed shape (2.6); empty-body expired-token - see 3.2; the surviving and sufficient mechanism is the parse-shape mismatch (2.3), which the claim's list did not name. | the claim's own candidate list vs code + probes | this round, 2.1-2.6 |
| 3.2 | The "documented empty-body expired-token shape" is NOT documented in this repo: a case-insensitive search of docs/, discussion/ and lib/ on 2026-12-15 found no file recording the eBay Browse "HTTP 200 with empty {}" behavior; the only expired-token texts in the repo are Supabase auth-link and eBay-connection UX strings (lib/authHash.ts:8, lib/ebayDraft.ts:219). The claim's citation to it is unsupported as of this round. It is also moot for today's zero: cc-mcp answered with hits, so no expired-token empty answer was in play on the probe (2.1). | whole repo text, 1 search pass | grep 2026-12-15; claim.md line 8; this is a gap, not a refutation |
| 3.3 | The zero, once parsed empty, is CACHED AS SUCCESS for 24 h: the comps route upserts the empty comps array with a fresh fetched_at (comps/route.ts:63-67) and a later call within TTL returns the cached empty body with status "cached" (comps/route.ts:56). So one bad parse pins "No active listings" on a card for a day even after a fix ships - a fix needs cache invalidation (refresh=1) or a TTL note to be visible. | repo code | comps/route.ts:56,63-67; lib/values.ts:6 (COMPS_TTL_MS = 24 h), read 2026-12-15 |
| 3.4 | There is a second, smaller zero-source in the same layer that the fix must not miss: normalizeComps drops entries without a positive numeric price (lib/values.ts:50-51) and cc-mcp's text embeds prices like "2.99 USD +2.00 ship" inside prose. Even if a future fix parses the text, "+2.00 ship" entries and graded-listing formats must be handled deliberately or the normalized count stays below the hit count. | all ebay_search text answers | cc_mcp_server.py text format (2.1 verbatim); lib/values.ts:44-59 |
| 3.5 | The funnel probe answer changed size between filing and this round (5 of 1178 hits 2026-12-14 per claim.md; 3 of 1191 hits 2026-12-15): the hit total and per-page rows drift with the live market, as expected. This does not affect the claim - both answers are non-empty on the same query - but any later round re-probing should expect different totals per day. | eBay EBAY_US live listings for the query, 2 days, 1 call each | claim.md:28-29; probe 2026-12-15 (2.1) |
| 3.6 | The Vercel-side environment (whether CC_MCP_URL / CC_MCP_TOKEN are set on the Vercel project) could NOT be inspected from the harness: no vercel CLI is installed and the .vercel/project.json carries no env data. Unverifiable here; however, per 2.5 it cannot be the observed zero mechanism. | the Vercel project's env vars | .vercel/project.json read 2026-12-15; `which vercel` empty; explicit gap |
| 3.7 | The app-side observations themselves (the actual "No active listings found." / "eBay returned no asking prices" answers for the Mendoza #351 card) could not be independently reproduced by this round: the routes require a signed-in Supabase bearer (comps/route.ts:41-42, price/route.ts:57) and public sign-ups are off. The observation rests on the claim filing's recorded evidence. GitHub issue #63 (and #59/#60) could not be fetched either: the GITHUB_PROJECT_TOKEN on file answers 401 Bad credentials (2026-12-15), matching the handoff note that board writes are blocked. | the app's live behavior; issues #59/#60/#63 | claim.md:25-33; curl api.github.com 401 2026-12-15; explicit gap, recorded, not guessed |

## 4. Explicit gaps (searched, not found, stopped)

- G1 Any eBay documentation of the Browse "HTTP 200 with empty body on expired token"
  behavior: not present in the repo, not searched on developer.ebay.com in this round
  (the mechanism is moot for the observed zero per 2.5). Stopped there.
- G2 The Vercel project's CC_MCP_URL / CC_MCP_TOKEN values: unreadable from this machine
  (3.6). Only the owner can confirm; per 2.5 the answer cannot change the verdict.
- G3 A live reproduction of the app's zero through the signed-in app UI: not possible
  without credentials (3.7). The parse replication (2.3) stands in for it and is exact -
  same captured body, repo's own function.
- G4 Prior rounds on C016: none existed before this file (the claim directory held only
  claim.md); no earlier model position to build on.

## 5. Bottom line for the falsifier

L1 is confirmed live (2.1): the market is NOT empty for the claim's exact query.
L2 rests on the recorded filing evidence; not independently reproducible without a
sign-in (3.7), but the two quoted messages map exactly onto code paths reachable from
a parse-to-empty (2.4).
L3 is proven with a named, sufficient mechanism: the cc-mcp returns its listings only
as formatted text in content[0].text (2.2, by design), while both app routes read
structuredContent first - which for ebay_search carries only {"tool","truncated"} -
and fall back to JSON.parse on prose that cannot parse (2.3, run against the real
captured body with the repo's own normalizeComps). A successful 3-hit answer becomes
zero comps, is cached as success for 24 h (3.3), and renders as exactly the two
observed messages (2.4). Three of the claim's four named candidates are excluded for
the observed shape (2.5, 2.6); the fourth (expired-token empty body) is undocumented
in the repo (3.2) and not in play today (2.1).

The claim holds, with one correction: the artifact is not in the request shape, the
transport, the rate limit or an expired token - it is a response-SHAPE mismatch in the
parse step of both routes (comps/route.ts:34-37, price/route.ts:44-47) against the
cc-mcp's text-only ebay_search contract (cc_mcp_server.py:922-926). Any fix must
parse content[0].text (or extend structuredContent), mind the 24 h empty-success cache
(3.3), and handle the prose price format deliberately (3.4).
