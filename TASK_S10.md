TASK S10 (nflinventory): works well on my phone at a show.

Repo: Next.js 16 (App Router), Supabase, Tailwind 4, TypeScript strict. Read AGENTS.md first. The binding spec is issue #17's body; this file restates it.

The story: as Dennis, at a card show on his phone, he looks up a card and records a cash sale in under 30 seconds.

REQUIRED (the four spec points, all of them):
1. At 375 px width: no horizontal scrolling except inside data tables, tap targets at least 40 px, the search box at the top of the inventory.
2. The inventory becomes a card list on small screens: player, card number, variant/parallel, value, status - compact rows, no desktop table chrome.
3. The card page shows "Record sale" near the top on mobile, defaulting to channel "show" and today's date (the sale-recording flow exists - S5; reposition/expose it for mobile, keep the desktop layout intact).
4. The app is installable: add a web app manifest (name, icons - generate simple icons from an existing asset or a solid-colour SVG->PNG if no icon exists; keep it minimal), theme colour, and the meta tags so the browser offers "Add to home screen".

VERIFY: `npm test`, `npm run typecheck`, `npm run build` all pass (report tails). Visual check: build + start on port 3125 and screenshot the inventory at 375 px into design-screenshots/s10/ (chromium is configured on this machine; if screenshots fail, say so plainly).

CONSTRAINTS: no version bump, no HANDOFF edit, no commit, no push, no live eBay calls, no secrets. SCOPE LIMIT: markup/classes, the manifest + icons (public/), at most small CSS additions in the existing globals, and the minimal logic to default the sale channel/date (client-side). Nothing else.
