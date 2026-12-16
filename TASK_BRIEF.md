## S12 · Match cards to the eBay catalog 🔜 (unparked 2026-12-15: the eBay developer approval is granted, key in Vercel)
- [ ] For cards without an ePID: search eBay's catalog by year + set + player + card #, then pick the parallel using the name mapping in the Whatnot project (`ebay-catalog-parallel-mapping.md`).
- [ ] Shows the candidates for confirmation; never assigns one silently.

---
*Binding spec: this issue body is the story's binding text (board doctrine, 15 Dec 2026). Source of record: issue #20 on the project board.*

## Owner rulings (16 Dec, comments): both questions answered
1. Bulk scope: YES - also a filtered "unmatched cards" list in the inventory view (one click per card from there), not card-page-only.
2. Priority: "shortest job next" - keep the build minimal; the per-card lookup and the unmatched list are the whole story, nothing more.

## Build notes from claim C008 (settled, corrections binding)
- "Map each variant" reads: map cards WITHOUT an ePID, on demand, cache in cards.ebay_epid.
- The primary path is eBay Catalog search (searchByKeywords / product search) with the app's USER token; the fallback is a keyword query built from checklist fields (card no, player, parallel via the naming table in data/parallel-names.json + lib/parallels.ts, RC/auto flags).
- FIRST BUILD STEP: a probe (a test-flagged endpoint or a script run against the real keyset) answering: does production Catalog search accept the app's user token? Record yes/no and fix docs/EBAY_SANDBOX.md lines 32-34 to match reality.
- A mapped ePID must be shown with its resolved catalog title + aspects BEFORE the owner confirms; never silent.
- If the probe fails, deliver the probe result and STOP (STORY_STATUS=blocked with the exact error) - do not build the UI on a broken token.

## UPDATE 16 Dec, after the first builder round: the probe is SETTLED
The probe ran live (docs/EBAY_SANDBOX.md now records it): the APP token is refused
(403/1100); the OWNER'S USER token is accepted (HTTP 204). Build on this:
- The lookup flow mints a user token from the caller's stored refresh token exactly like
  the draft flow does (lib/ebayDraft.ts userAccessToken + the ebay_tokens row) - no new
  credential path.
- Catalog search is the primary attempt, but expect 204/no-match for most cards: the
  KEYWORD FALLBACK (Browse API search with checklist keywords, Browse scope rides the
  same user token) is the workhorse - build it first-class, not as an afterthought.
- The probe step in the brief is DONE; do not re-run it. Build the lookup, the candidate
  confirmation UI, and the unmatched-cards list per the original brief.
