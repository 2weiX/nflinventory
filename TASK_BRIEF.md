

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
## S20 · Save stays on the card view 🔜 P2 (owner request, issue #54)

*As Dennis, I edit a card, hit save, and stay on the card - the save applies and the view
stays; I navigate away myself.*

- [ ] The card page's save keeps the current card mounted: apply the row, refresh the state
      in place, show "Saved." - no redirect to the inventory list. "Save & add another" keeps
      its existing behavior (that is the next-card flow, by design).
- [ ] A stale-row guard: if another user changed the card meanwhile, the save surfaces the
      conflict instead of silently overwriting.
- [ ] Tests: save-no-redirect, the add-another redirect preserved.

---

---
*Binding spec: this issue body is the story's binding text (board doctrine, 15 Dec 2026). Source of record: issue #62 on the project board.*