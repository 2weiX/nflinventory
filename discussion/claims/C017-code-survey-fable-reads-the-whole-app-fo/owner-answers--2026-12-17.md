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

# Addendum 2, later 17 Dec (owner answer to Q3)

**Q3 DECIDED - interactive rule, not a hard block.** Owner wording: "deleting
or selling a card from a live lot should ask if to delete the lot... if yes,
delete the lot and delete/sell the card."

Reading of the ruling:
- Any interactive surface (card page delete, card page record sale, mass
  delete, import undo) that targets a card in a live lot first ASKS: delete
  the lot? Yes = the whole lot is deleted (or marked sold, for the sell case)
  and the card action then proceeds. No = the action is refused and the card
  stays in its lot.
- Non-interactive writers (the three MCP tools, raw SQL) cannot ask. They
  refuse with a plain message naming the live lot, so the connector can relay
  the choice to the owner in conversation. A DB trigger is NOT the chosen
  mechanism; the refusal can stay at the tool/route layer.
- This reshapes findings 2, 3 and 4 of the survey: the fix is a shared
  ask-or-refuse guard, not silent enforcement.


# Addendum, later 17 Dec (owner answer to Q4)

**Q4 DECIDED.** The lot publish path is INTENDED. Owner wording: "MCP can not
create drafts visible to web sadly, so yes I'd like to create drafts but need
the app to be able to show them to me."

Reading of the ruling:
- Drafts stay the currency of the eBay integration; publishing a lot through
  the app's own publish route (human-confirmed, `app/api/lots/[id]/publish`)
  is the accepted exception. AGENTS.md gets that exception written down (doc
  change follows the loop's bridge rule, not this note).
- NEW WANT filed as a story: the app must SHOW eBay drafts to the owner,
  including drafts that MCP/Claude created outside the app's own createDraft
  flow. Today those are invisible in the UI, which is why the publish route
  grew in the first place.

