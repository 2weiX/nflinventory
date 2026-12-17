---
claim: C017-code-survey-fable-reads-the-whole-app-fo
author: owner (Dennis, answers relayed by Ultron)
date: 2026-12-17
type: owner-answers
---

# Owner answers to the round-1 open questions (17 Dec 2026)

1. **HARNESS_SCAN_URL shape** - owner unsure of the consequences; explanation
   requested. NOT decided. (Consequence summary: with the full `.../cc/mcp`
   value the five bare callers are correct and the pairing/split job calls
   build `.../cc/mcp/mcp` and 404; with a base URL it is the reverse - one
   half of the scan chain points wrong today either way. Proposed fix: one
   shared URL normalizer for all six call sites; the decision is only which
   shape the env var carries going forward. Low risk.)
2. **Currency contract - DECIDED.** Some sources provide USD, some EUR; in
   the app everything is normalized to EUR. MCP tool schemas, prompts and the
   lot offer price get aligned to that contract.
3. **Lot membership rules** - owner unsure of the consequences; explanation
   requested. NOT decided. (Consequence summary: a DB trigger makes MCP,
   browser and raw SQL all obey the live-lot rule, but it must exempt the
   lot's own sold-cascade path or selling a lot breaks; the no-migration
   alternative is adding the browser's check to the three MCP tools, which
   still leaves raw SQL writers bypassing.)
4. **Publish policy** - owner asks "meaning what?". Explanation: AGENTS.md
   says eBay integration creates DRAFTS only; finding 27 says a lot publish
   route exists that publishes. Question: is that route an intended exception?
   If yes, AGENTS.md documents the exception and who may call it; if no, the
   route is removed or downgraded to draft.
5. **Migration state - SETTLED BY LIVE PROBE (harness, 17 Dec).** All four
   migrations 0013-0016 are applied to project `ngxfvhlbrhlqarpwavcf`:
   `ebay_oauth_states` + `ebay_alerts` (0013), `request_user_id()` +
   `cards_id_user_key` + `listings_one_ebay_draft_per_card` (0014),
   `set_card_price()` (0015), `boards`/`board_spots`/`board_requests` (0016).
   Read-only pg_catalog and REST probes; no schema was changed. No action.
6. **nfl_mcp role and `ebay_tokens` - YES, acceptable.** Accepted as-is;
   revisit when a second user exists.
7. **Delete policy - YES.** Single-card delete and import-undo get the same
   guards as mass delete (sales, live lot, live draft).
8. **Live RLS test** - owner asks "meaning what?". Explanation: today
   `rls_live_test.py` can pass while having tested nothing (a vacuous pass),
   and `rls.sql` does not cover the newer tables. Proposal: (a) the test fails
   loudly when it would prove nothing, (b) CI applies `rls.sql` to a scratch
   database on every push so RLS drift is caught automatically. Cost: CI needs
   a scratch database (second Supabase project or local container). Decision
   is whether that cost is wanted.
