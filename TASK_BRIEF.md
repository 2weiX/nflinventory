

## House rules (violations fail the review)
- Stay in THIS worktree and branch. Do NOT push, do NOT merge, do NOT touch
  package.json's version field, docs/HANDOFF.md, secrets/.env*, or discussion/.
- The orchestrator bumps the version and writes the handoff at merge time.
- Money is integer cents in EUR; convert only at the edges. Pure logic in lib/ with
  node --test tests in lib/*.test.ts. No new UI framework or ORM. The repo is public:
  never put secrets in code or NEXT_PUBLIC_*.
- Follow the existing patterns (read the neighbouring code before writing).
- Gates before you finish: npm test && npm run typecheck && npm run build, all green.
- End your final answer with: STORY_STATUS=done|blocked, then files-changed and the
  test pass counts.

## The story (binding spec from its GitHub issue)
## Mass actions in the inventory view 🔜 (owner request, filed 2026-12-15)

*As Dennis, in the main inventory view I tick several cards and act on all of them at
once - delete them, edit a field they share, or send them to a lot - and the app tells
me exactly what it did and refuses, per card, whatever it cannot do safely.*

### What exists already (do not rebuild)

- **Lots** (Feature B, shipped): selecting cards and listing them as ONE lot exists -
  `ebay_draft_lot` / the lot flow. The story wires multi-select INTO that flow, it does
  not reinvent it.

### User flow

1. The inventory view gains a selection mode: a checkbox per row, a select-all, and
   "select everything currently filtered" (the filter from S2 is the scope picker).
2. With a selection active, an action bar appears: **Delete · Edit · Lot · Mark sold** (the owner added 'mark sold' on 15 Dec: quick-marking a few cards as sold, selling them together, or deleting mistaken double-imports).
3. **Mark sold:** bulk status change to sold, same guard-aware per-card summary; cards without a recorded sale get one created (the sale record matters for profit) or the owner is asked which - per-card outcome in the summary.
4. **Delete:** two-step confirm ("delete 12 cards?" with the count restated). Cards that
   are in a lot or hold a live eBay draft are skipped, not failed silently - the summary
   lists them with the reason (the existing lot/draft guards stay authoritative).
4. **Edit:** only fields that make sense in bulk (status, location/note, price fields
   explicitly NOT - pricing is per-card by design). One form, applied per card, with a
   per-card result list.
5. **Lot:** the selection hands off to the existing Feature B lot flow as its card list.
6. Every action ends with a summary: "deleted 9, skipped 3 (2 in lots, 1 live draft)".
   Partial success is never silent.

### Edge cases (from real data shapes)

- Mixed selection: some cards deletable, some guarded - per-card outcome, one summary.
- A card is sold: delete means removing the record? Sold cards are excluded from bulk
  delete by default (they are financial records) - explicit override with a warning.
- The selection survives pagination? No - selection is per current view, stated in the UI.
- Two users acting at once: the save path's stale-row guard (S20's) applies per card.

### Acceptance

- [ ] Selection mode with checkboxes, select-all, select-filtered.
- [ ] Bulk delete with two-step confirm, guard-aware skips, and a numbered summary.
- [ ] Bulk mark-sold with the sale-record question answered per the owner's choice.
- [ ] Bulk edit for the safe shared fields with per-card results.
- [ ] Selection hands off to the Feature B lot flow unchanged.
- [ ] Tests: selection state, guarded skips, summary counts, the sold-card exclusion.

---
*Binding spec: this issue body is the story's binding text (board doctrine, 15 Dec 2026).
Owner request #64, written up 15 Dec.*
