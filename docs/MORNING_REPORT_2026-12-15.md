# Morning report — 15 Dec 2026

## What you asked for overnight, and where each piece stands

1. **"Find a way to do better OCR and get the token working."**
   Done to the limit of physics. The token string was read three independent ways
   (vision on both screenshots + tesseract ensemble on the Drive screenshot): all
   three agree character for character. I then tested all 432 ambiguous-glyph
   variants (0/O, 1/l/I, S/5, B/8) against GitHub live: none authenticates. GitHub
   rejects the string on every endpoint with "Bad credentials" — including the plain
   /user call. A rejected-everywhere token is not a scope problem; it does not exist
   as a live credential. Its own generation page says "You won't be able to see it
   again!": once that page is left (or the token regenerated/deleted while closing
   tabs), the displayed value is unrecoverable. **The fix is one fresh generation:
   Tokens (classic) → the `harness-board` row → Regenerate token → paste the new
   value directly in chat.** (You sent two values; both are dead server-side. The
   screenshot itself even carries the clue — the Delete/Regenerate row.)

2. **A worse find from the same evening: the git credentials file is clobbered.**
   `~/.git-credentials` was overwritten at 00:04 with the literal placeholder
   `ghp_FAKE…0000` — so the working fine-grained PAT that did every write today
   (comments, closes, labels, all pushes to 23:15) is gone from this box. No script
   here writes that placeholder. Consequence: every GitHub WRITE from the harness
   (issue comments/labels/closes, story-body migration, pushes) is blocked until one
   working token exists. Reads of the public repo still work anonymously.

3. **"Triage the complete board of issues."**
   Triage is DONE as decisions; applying them to the board needs the token. Applied
   before the block landed: #53/#55 closed as answered (per-user eBay binding ruling
   + identity-move SQL), S19/S20 written into STORIES.md and mirrored as issues
   #61/#62, C016 claim filed (#63) with live evidence for the comps zero-hit bug,
   #54/#56/#57/#58 labeled enhancement and cross-linked, #59/#60 labeled bug.
   The board columns (Inbox/Triaged/Next/Building/Done) still show the 24 Nov state:
   36 open issues, of which the board has no row for #59-#63 and stale columns for
   the rest. `tools/board_sync.py board-truth` prints the full delta the moment a
   token works; `board-sync` applies it.

4. **"Align with your MD file" (the board-as-source-of-truth flip).**
   Staged, not flipped. `tools/board_sync.py` carries the migration (story text ->
   issue bodies) and the doctrine text is drafted. I deliberately did NOT retire
   STORIES.md: the migration into issue bodies is blocked by the token, and retiring
   the spec text before its new home is populated would leave agents spec-less. The
   flip happens in one command after the token lands: migrate-stories -> verify ->
   STORIES.md retires to an archive pointer -> AGENTS.md doctrine rewrite -> board
   synced -> sync cron wired.

5. **Also shipped before the block (0.5.5 -> 0.5.11, all deployed READY):**
   - 0.5.7: the scan pairing fix — the pair request was over Vercel's 4.5 MB cap, so
     pairing/identification/rotation all died at once. Your re-test confirmed it works.
   - 0.5.8: per-comp "use as comp / est." buttons on the research page.
   - 0.5.9: the card-page "Update price from eBay" button (harness path), live-tested
     on your Jeanty card; caught and fixed the duplicate-key crash on second refresh.
   - 0.5.10: price pulls are market data for EVERY user (your ruling) — the route now
     reads on the application credential and writes through the caller's own RLS.
   - 0.5.11: comps recorded in EUR at the daily reference rate + the estimate ladder
     (exact card -> set -> player+year) when the exact card has no asks, with the
     tier named in every reply.

## Open for you this morning

1. **Paste one fresh classic token** (`project` scope; if you want it to also do
   issues and pushes: add `repo` + delete the old one) — Regenerate on the existing
   row, copy the new value, paste here. That unblocks: the board sync, the story-body
   migration, the STORIES.md retirement, issue writes, and pushes.
2. The comps bug (#59/#60, C016) is queued for the claim loop; the estimate ladder
   from 0.5.11 may already answer the Mendoza case (the relaxed search hit
   "Fernando Mendoza 2026" returned 5 of 38,588 hits through cc-mcp) — worth one
   click before the loop runs.
3. The estimate wiring to the cc science (`pc`, stored `price_estimate`, PSA 10) is
   designed and its source verified live (786 sets, cutoff today); it lands as the
   first S19 work item.
