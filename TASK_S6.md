TASK S6 (nflinventory): export and back up.

Repo: Next.js 16 (App Router), Supabase, Tailwind 4, TypeScript strict. Read AGENTS.md first.

The story: as Dennis, I can export my data and back it up, so nothing I built in the app is locked in.

REQUIRED:
1. GET /api/export/cards: the signed-in user's complete cards table as CSV (all columns, proper CSV quoting, BOM-free UTF-8). Content-Disposition attachment.
2. GET /api/export/sales: the same for sales + listings (two endpoints or one combined - your call, keep it simple and documented in the route comment).
3. GET /api/export/backup: a single JSON file with the user's cards, sales, listings and values history, clearly versioned ({ exported_at, version: 1, cards: [...], sales: [...], listings: [...], value_history: [...] }). This is the machine-readable backup.
4. UI: an "Export & backup" section on the eBay page is wrong - put it on the inventory page (app/page.tsx) footer area or a small settings-ish corner: three links (Cards CSV, Sales CSV, Full backup JSON) using the signed-in session. Mobile-tappable.
5. Tests (node --test, existing stub style): CSV quoting with commas/quotes/newlines in fields, the backup shape, and that the routes only ever return the signed-in user's rows.
6. Run `npm test` and `npm run typecheck`; both must pass. Report commands + tails.

CONSTRAINTS: no version bump, no HANDOFF edit, no commit, no push, no secrets, read-only (no writes anywhere). SCOPE LIMIT: two/three new route files, one lib helper + test, app/page.tsx markup, app/ebay/page.tsx untouched.
