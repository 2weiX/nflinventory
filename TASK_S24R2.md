TASK S24R2 (nflinventory): design round TWO - the owner saw round one and said "there is not really a change visible". Be bold but safe.

Repo: Next.js 16 (App Router), Tailwind 4. Read AGENTS.md first.

WHAT ROUND ONE DID (too timid): class/markup tweaks across 11 pages, ~40 lines. The owner could not see a difference. Your job is a REAL, visible upgrade.

REQUIRED - a coherent visual identity, applied everywhere:
1. A visible design language: a distinct accent colour used consistently for primary actions and active states (pick one that suits a card-collection app; define it as Tailwind arbitrary values or extend the palette inline - NO new dependency, NO tailwind.config restructure unless trivial), a clear page header pattern (app name + page title + the user's context), and consistent card/tile styling across inventory, boards, lots, sales, scan, entry, research.
2. The inventory home page is the showcase: the card list becomes proper tiles/rows with the photos where they exist (the card photos feature shipped - lib/cardPhotos.ts builds URLs; use it read-only), value and status visually distinct, filters and search visibly styled.
3. Empty states that guide: every list (inventory, drafts, lots, sales, boards) gets a real empty state with a one-line call to action - not blank space.
4. Mobile spine: at 375 px the primary navigation/CTAs are reachable (sticky bottom bar for the main actions is allowed if pure CSS/markup), tap targets >= 40 px.
5. Dark-mode correctness: if the app supports dark mode, check both; if not, keep the light theme consistent.

HARD LINES: zero behavior changes (no logic, no routes, no lib/), no new dependencies, money rendering conventions unchanged, tests green (`npm test`, `npm run typecheck`, `npm run build` - report tails). The owner reviews screenshots AFTER merge, so the changes must be safe-by-construction: classes and markup only.

VERIFY: build + start on port 3124, run the gate:
  /home/dennis/nflinventory/.claude/skills/impeccable/scripts/impeccable detect http://localhost:3124/ (and /login)
report before/after finding counts for what you can reach, save screenshots into design-screenshots/round2/, kill the server. If the gate errors, report its exact output - never guess.

SCOPE LIMIT: app/ and components/ markup/classes, one Tailwind palette addition if needed. Nothing else.
