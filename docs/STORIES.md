# User stories and acceptance criteria

The single source of truth for what this app must do. Agents: pick the highest-priority story that isn't **Done**,
follow `AGENTS.md`, and prove every acceptance criterion before you mark a story Done.

**User:** Dennis, an NFL card collector and seller. He buys breaks on Whatnot and sells singles on eBay, Whatnot and at shows.
He works at a desk for bulk jobs and on his phone at shows. He also works through Claude, which has his own
"football" MCP (sets, checklists, odds, box prices, card prices) running on his Hermes harness.

**The systems this app draws on (state as of 2026-11-20, verified live):**

- **The football MCP** (`dennis.taila812b8.ts.net/cc/mcp`, local `127.0.0.1:8742/mcp`; caps 20 req/min/token,
  30 s statement timeout, SELECT-only role) serves **seven live products**: Flagship 2026 (43,770 variants),
  Chrome 2026 (25,091 variants, 15,162 numbered print runs, 2,603 official odds rates across 8 box formats),
  Chrome 2025 (24,220), Midnight 2026 (7,543), Inception 2024+2026 (13,546), Heritage 2026 (8,891),
  Donruss/Optic 2022–2025, and 1990 Panini Score (934 variants with ~4,600 immediate vintage comps).
  Tools: `pc` (prices, /N run queries), `odds` (per-format pack rates), `checklist`, `box` (EU sealed
  basis `v_box_basis`), `sets`, `status`.
- **`2weiX/breakdata`** on GitHub: Whatnot football boards hand-classified (321+ boards at ingest;
  `breaks.csv` one row per break with seller/product/mechanic/prices, `spots/<break_id>.csv` per spot,
  daily scans in `scan/`). S16's harness side reads it; its columns are the ingest payload's source.
- **The break economics tables** in the same football database (`break`, `spot`, `spot_event`,
  `sold_rate`, `purchase`): realized spot sales, not just asks. Value refreshes (S8) can cite realized
  comps (`football:sold_rate`) alongside ask comps (`football:pc`).
- **The overnight discussion loop** in `bin/`+`discussion/` argues about what the stories should be; a
  claim that reaches a verdict proposes a story change here (see AGENTS.md's loop section).

**Status key:** ✅ Done · 🔜 Next · ⏳ Blocked · 💤 Later

| ID | Story | Priority | Status |
|---|---|---|---|
| S1 | Sign in, private data | P0 | ✅ v1 |
| S2 | Browse and find cards | P0 | ✅ v1 |
| S3 | Add and edit a card | P0 | ✅ v1 |
| S4 | Import any inventory sheet | P0 | ✅ v1 |
| S5 | Record a sale, see profit | P0 | ✅ v1 |
| S6 | Export and back up | P1 | ✅ v1 (CSV); JSON backup 🔜 |
| S7 | Claude can work with my inventory (MCP) | P0 | 🔨 built (ed2cee9); awaits the Supabase OAuth Server enable (owner) + the claude.ai end-to-end test |
| S8 | Claude refreshes values with my football MCP | P1 | 🔜 (needs S7 live + the value-history write) |
| S9 | Value history per card (+ the price-research screen, from issue #3) | P1 | 🔨 built (3e68b9f); awaits migration 0004 + the first manual value entry |
| S17 | Add-card flow: pick from what the football MCP knows | P1 | 🔨 built (efd28a2); awaits migration 0003 + the checklist_cache policy call |
| S10 | Works well on my phone at a show | P1 | 🔜 |
| S16 | Whatnot board prices from the harness (desktop) | P2 | 🔜 |
| S11 | Create an eBay draft in one click | P0 | 🔨 built (ed9dcc5, no-ePID default path); awaits the redirect-URL registration (owner) + Vercel env + #36 condition validation |
| S12 | Match cards to the eBay catalog | P1 | 🔨 production taxonomy + Browse live now; Catalog product search and the sold-comps API are gated |
| S13 | Whatnot integration | P3 | 💤 |
| S14 | Link cards to the break they came from | P3 | 💤 |
| S15 | Scan photos to add cards | P1 | 🔜 built (bdd164e, checker-fixed c00637c); awaits migrations/env + #36 condition validation |
| S15c | Multi-card sheets: crop cascade + front/back pairing | P2 | 🔨 stage A+B built (1537ad6, a20b3bb, faithful cut13/cut15 port, corpus-verified); awaits real-scan validation |
| S18 | Magic-link sign-in and password reset | P1 | 🔜 filed 2026-12-04 (issue #47); Supabase Auth supports both natively |
| S15d | MCP scan_card tool + cowork vision workflow | P1 | 🔜 filed 2026-11-30; blocked on S7 endpoint going live; owner's manual scan-6 sessions are the reference |

---

## S1 · Sign in, private data ✅
*As Dennis, I sign in once and only I can see my cards, so a public URL and a public repo are safe.*

- [x] Email + password sign-in; signed-out visitors are sent to `/login` from every page.
- [x] Every table has row-level security: user B reading or writing user A's rows gets 0 rows / an error. (Verified with a two-user SQL test in a rolled-back transaction.)
- [x] Only the publishable Supabase key is used in the browser. No secret or service-role key exists in the repo or in `NEXT_PUBLIC_*` variables.
- [ ] Setup note: after Dennis creates his account, "Allow new users to sign up" is off. (Manual step for Dennis.)

## S2 · Browse and find cards ✅
*As Dennis, I find any card in seconds by player, number, parallel or print run.*

- [x] Search matches player, card #, parallel, team, set, insert and `/N` ("hurts", "NFLS-35", "/99"). All words must match.
- [x] Filters: status (default: in stock + listed), set, has eBay catalog ID, grading candidates.
- [x] Sort: value (high→low, default), player, card #, newest.
- [x] Identical copies collapse into one row with ×N (toggle).
- [x] Totals line shows the card count and estimated value of what's filtered.
- [x] Select rows → change the status of all of them in one action.

## S3 · Add and edit a card ✅
*As Dennis, I add a new card fast and fix any detail later.*

- [x] Required: card number and player. Everything else optional.
- [x] Fields: year, brand, set, insert, card #, player(s), team, jersey #, parallel, /N, copy #, auto (on-card / sticker / unknown), RC, patch, grade-it, grader, grade, status, cost, value, ask price, price source link, eBay ePID, notes.
- [x] "Save & add another" keeps year, brand, set and team for the next card.
- [x] Duplicate makes a copy; Delete asks first and can't be undone.
- [x] Shows an eBay title of at most 80 characters with a Copy button.

## S4 · Import any inventory sheet ✅
*As Dennis, I bring in any sheet, including ones I haven't made yet, without code changes.*

- [x] Sources: `.xlsx` (choose the tab), `.csv`, or a Google Sheets link shared as "anyone with the link".
- [x] Columns are guessed from their headers; every guess can be changed; unknown columns default to "ignore".
- [x] Year, brand, set and status for the whole sheet are guessed from the file name and editable.
- [x] Preview shows the first 25 cards, the number ready and the number skipped (rows without a card number).
- [x] Warns when the same file and tab were already imported.
- [x] Each import can be undone in one click.
- [x] Both real sheets parse: `toppsinventory` 82/82, `inceptioninventory` 73/73 (`npm test` covers the rules).
- [ ] 🔜 Imports over 1,000 rows still work (chunked inserts exist; add a test).

## S5 · Record a sale, see profit ✅
*As Dennis, I know what I actually made on every card.*

- [x] Record a sale with channel (eBay, Whatnot, show, other), date, price, fees and shipping; the card becomes Sold.
- [x] Profit = price − fees − shipping − cost (missing cost counts as 0). The `card_profit` view and the UI agree.
- [x] Sales page: totals per year (revenue, fees + shipping, cost, profit), per channel, and a CSV export.

## S6 · Export and back up
- [x] CSV export of the current inventory view.
- [ ] 🔜 One-click JSON backup of all tables, and a restore that refuses to create duplicates.

---

## S7 · Claude can work with my inventory (MCP) 🔨 P0

**Owner ruling (issue #14, 2026-12-04):** *"Just connect to my MCP on my own harness, at
least until I want to give this app into production for the public, and use the connection
from the harness through Supabase and inventory searches."* The Supabase OAuth 2.1 server
flow is parked (it returns when the app goes public). The near-term path: serve the
inventory MCP from the HARNESS (the cc-mcp pattern: loopback bind, bearer token, funnel
path) so claude.ai / cowork connects with the existing token infrastructure. The S7 tool
code is unchanged - what changes is where it is served and how it is authenticated.
*As Dennis, I ask Claude, on any device, "what Mendoza cards do I have in stock?" or "mark the Hurts /99 as sold for $40 on Whatnot", and it happens in my app.*

**Design constraints**
- A remote MCP server inside this app at `/api/mcp` (Streamable HTTP), deployed on Vercel. Use the official `@modelcontextprotocol/sdk`.
- Claude connects from Anthropic's cloud, so the endpoint must be public HTTPS on port 443.
- Auth: OAuth 2.1 as the MCP spec requires, so it can be added in Claude under Customize → Connectors → custom. Use Supabase Auth as the identity provider. Every tool call runs **as the signed-in user**, so row-level security still applies. Never use the service-role key for tool calls.

**Tools** (names are a contract; keep them stable)
| Tool | Does |
|---|---|
| `search_cards` | Same filters as S2 (query, status, set, has_epid, grading). Returns compact rows with an id. |
| `get_card` | One card with all fields, its sales and its listings. |
| `add_card` | Creates a card. Validates like S3. Returns the id. |
| `update_card` | Changes the given fields only (partial update). |
| `set_status` | Status for one or many card ids. |
| `record_sale` | Same rules as S5. |
| `inventory_summary` | Counts and values by status and set, plus profit year-to-date. |

**Acceptance criteria**
- [ ] Without a token, `/api/mcp` returns 401 with a `WWW-Authenticate` header pointing to the protected-resource metadata. The OAuth discovery endpoints work.
- [ ] Added as a custom connector in claude.ai: sign-in completes in the browser and all 7 tools are listed.
- [ ] Tested in claude.ai: each of these works end to end:
      "how many cards are in stock and what are they worth?",
      "find my Caleb Williams cards",
      "add 2026 Topps Flagship #151 Fernando Mendoza, /150, value $160",
      "mark that card sold on eBay for $175, fees $23, shipping $1".
- [ ] A second test account's token cannot read or change the first account's cards through any tool.
- [ ] Money goes in and out as dollars in tool arguments and results, and is stored as cents. Bad input gets a clear error, not a crash.
- [ ] `docs/MCP.md` explains how to add the connector and lists every tool with an example.
- [ ] Unit tests for argument validation and the dollars ↔ cents conversion.

## S8 · Claude refreshes values with my football MCP 🔜 P1 (needs S7, S9)
*As Dennis, I tell Claude "update the values of my in-stock Flagship cards" and it prices them with my football MCP and writes the new values into the app.*

- Claude does the orchestration: it uses both connectors in the same chat. The app doesn't call the football MCP itself.
- [ ] `update_card` (or a new `set_values` tool for many cards) accepts a value **with its source** and a date. The value goes to `estimate_cents` and into the history from S9.
- [ ] A test in claude.ai with both connectors updates at least 10 cards. Each changed card shows its new value, source and date.
- [ ] Cards the football MCP can't price are left unchanged and listed back to Dennis. No zero or blank values get written.

**Value sources (the football MCP, verified live 2026-11-20):**

| Source id | What it is | Use for |
|---|---|---|
| `football:pc` | ask comps from `card_price` (SCP loose/cib/graded) | default valuation |
| `football:sold_rate` | realized sales from the break economics tables (`sold_rate`, `purchase`) | realized-comp sanity check |
| `football:box_basis` | EU sealed-box basis per product and format (`v_box_basis`) | sealed/break cost side |
| `football:odds` | official per-format pull rates (e.g. Chrome 2026: 588 labels × 8 formats) | expected-value math on packs/breaks |

**Constraints the refresh must respect (from the MCP's actual caps):**
- The football MCP allows **20 requests/minute per token** with a **30 s statement timeout**. A bulk refresh
  of 100+ cards must pace itself (~5 minutes for 100 `pc` calls) — Claude batches and paces; the app never
  assumes the whole stock can be refreshed in one call.
- Print-run queries go through `pc`'s `/N` run filter (e.g. `mendoza chrome /299` resolves the Lavender
  Refractor) — the source string in the value history records the exact query, so a value is traceable.
- The MCP is SELECT-only: it can price but never mutate anything. All writes happen through this app's own MCP.

## S9 · Value history per card 🔜 P1 (now also the price-research screen, from issue #3)

**Issue #3 (Dennis, reviewing the mockups):** from a card, see what it is worth and where. The
history below is the core; the price-research screen is the same data with a wider window - per
card: the value history, and (per the C010 owner decision, 2026-11-24) the football MCP stays the
primary price while a separate section shows eBay comps for the same card: the last-3 asking
prices via the Browse API (open with the production keys), upgraded to the last-3 SOLD comps
(Marketplace Insights) if and when the growth-check access lands. On-demand per card view and
cached, never a bulk crawl.
*As Dennis, I see how a card's value moved and where each number came from.*

- [ ] New table `card_values` (card_id, value_cents, source, observed_at, user_id) with row-level security, plus a numbered migration in `supabase/migrations/`.
- [ ] Changing the value in the UI or through MCP adds a history row. The card keeps the latest value in `estimate_cents`.
- [ ] The card page shows the history (date, value, source). The inventory shows the source and date of the current value on hover.

## S10 · Works well on my phone at a show 🔜 P1
*As Dennis, at a show I look up a card and record a cash sale in under 30 seconds on my phone.*

- [ ] At 375 px width: no horizontal scrolling except inside the table, tap targets at least 40 px, and the search box at the top.
- [ ] Inventory becomes a card list on small screens: player, #, variant, value, status.
- [ ] The card page shows "Record sale" near the top on mobile, defaulting to channel "show" and today's date.
- [ ] The app can be added to the home screen (web app manifest and icon).

## S16 · Whatnot board prices from the harness 🔜 P2

**Owner direction (issue #22, 2026-12-04):** Dennis already runs an MCP integration on
Whatnot. The imagined flow: tap a card in the app -> "Sell on Whatnot" -> creates the
inventory item and adds it to the running show, no manual Whatnot fiddling. **Needs
scoping first**: what can the Whatnot MCP create (listings? show entries?), what its
write capabilities and limits are. The board-price ingest stays as specced; the
selling-side flow rides on the Whatnot MCP's capabilities once scoped.

*As Dennis, I open the app on my desktop and see every Whatnot board my harness scraped this hour. For each spot I see the room price, the card value and my max bid, with good buys flagged. When I paste a board link the harness hasn't seen yet, it gets priced on the next run.*

**Who does what**
| Where | Does |
|---|---|
| **Hermes harness** (Dennis's, hourly) | Scrapes Whatnot boards (read-only), saves board numbers and data to GitHub, prices each board with the football MCP (room price + card value + max bid), and **pushes the result to this app**. |
| **This app** | Receives and stores the priced boards, shows them, takes "please price this link" requests, records which spots Dennis bought. **The app does no scraping and no pricing maths.** That keeps one pricing model, on the harness. |

**Desktop first.** The board screens are built for a desktop width. On the phone they only need to be readable (S10 rules don't apply here).

**What the app builds**
1. **Ingest endpoint** `POST /api/ingest/boards`: the harness sends one or many priced boards as JSON. Idempotent per Whatnot break id: resending replaces that board's spots. Authenticated with a long random `INGEST_TOKEN` (Vercel env, server-only; the harness keeps the same value). Rows are written as Dennis's user (`OWNER_USER_ID` env) using the Supabase secret key **on the server only**.
2. **Request queue**: pasting a Whatnot link in the app stores the break id in `board_requests` (status: waiting / priced / failed + reason). The harness picks them up with `GET /api/ingest/requests` (same token) and marks them done when it pushes the board.
3. **Boards list** (desktop): newest first. Seller, product, box kind, boxes, start time, mechanic, whole-board ratio (total asks ÷ (boxes × box cost)), number of buy flags, last priced.
4. **Board page**: per spot: ask or sold price, room price, card value, max bid, edge (max bid − ask), flag, and the number of boards behind the room price. Sorted by edge. Random-team boards are labelled. A standing .20 discount shows the effective ask. A "data age" warning shows when the last push is over 2 hours old.
5. **"I bought this spot"** with the price paid (feeds profit and S14 later).

**Payload contract** (`docs/INGEST.md`; the harness must match it, so version it)
```json
{
  "version": 1,
  "boards": [{
    "break_id": "6155252", "url": "https://www.whatnot.com/...", "seller": "zo20rips",
    "title": "...", "product": "2026 Topps Inception", "box_kind": "hobby", "boxes": 4,
    "mechanic": "auction|list|rtb|rtb-div", "currency": "EUR", "starts_at": "2026-11-22T19:00:00Z",
    "sold_out": false, "box_cost_cents": 21900,
    "model": "breakwatch min(fair_retail,fair_sold) v3", "priced_at": "2026-11-21T22:00:00Z",
    "spots": [{ "name": "Las Vegas Raiders", "kind": "team|team-player|team-others|multi-team|blank",
                "ask_cents": 3100, "sold_cents": null, "room_cents": 2850, "room_n": 27,
                "card_cents": 2400, "card_coverage": 0.62, "max_bid_cents": 2400 }]
  }]
}
```

**Acceptance criteria**
- [ ] Ingest rejects a missing or wrong token (401), an unknown `version` (400) and a malformed board (400, with the reason). It never writes partial boards.
- [ ] Sending the same board twice gives one board with the newer spots, not duplicates.
- [ ] Tables `boards`, `board_spots`, `board_requests` with row-level security (Dennis reads; only the server writes ingest rows) and a numbered migration.
- [ ] Paste link → request shows "waiting" → after a simulated harness push it shows the priced board. Tested with a script in `scripts/` that posts a sample payload.
- [ ] Money as cents with the currency per board. No conversion.
- [ ] Unit tests: payload validation, buy-flag and edge maths, whole-board ratio, .20 discount detection, stale-data warning.
- [ ] `docs/INGEST.md` documents the endpoint, the payload, the token setup and a curl example for the harness side.
- [ ] Secrets: `INGEST_TOKEN` and the Supabase secret key exist only in Vercel env vars and on the harness, never in the repo or browser code.

**Harness side (not in this repo, for Dennis's harness agents):** add a step after hourly pricing that posts to `/api/ingest/boards`, and poll `/api/ingest/requests` for pasted links.

**Edge cases to handle (found 2026-11-20, from breakdata's real data and the pricing flow):**

| # | Edge case | Handling |
|---|---|---|
| 1 | Spot names collide inside one board (two `Las Vegas Raiders` team spots in a mixed case) | Spots are keyed by **index within the board**, never by name. The UI shows the index. |
| 2 | A board is cancelled or refunded **after** Dennis bought a spot | Carry `wn_status` into the payload (`status: completed\|cancelled\|...`). A bought spot on a cancelled board shows "refunded/never ran" and is excluded from profit until Dennis confirms the money came back. |
| 3 | Division-structure boards (`AFC North` spots) — spot content alone cannot classify them | Carry breakdata's classification provenance flag (`hand-veto` vs `category-inherited`). The UI labels confidence. |
| 4 | Mixed-product boards (Flagship + Chrome boxes in one case) | One `product` field per board is a lie. Allow a per-spot product override; the board keeps the majority product. |
| 5 | No card value for a spot (blank spots; college players in products the platform doesn't cover - Donruss 2026 is staged but not seeded) | `card_cents: null` is legal. Max bid falls back to `room_cents - margin`; the UI shows "unpriced" and never flags a buy on a null value. |
| 6 | A US seller's board priced in USD | `currency` is per board, no conversion (already in the contract). The UI displays non-EUR currency prominently; totals that mix currencies are per currency only. |
| 7 | The `.20` effective-ask discount is house-specific | Per-seller config on the harness, not a global constant. The payload carries the discount already applied. |
| 8 | A board is still live when priced (asks move every minute) | Prefer completed boards. A live board's pricing carries `volatile: true`; the staleness warning for those is minutes, not hours. |
| 9 | Concurrent double-ingest of one board (harness retry after a timeout) | The replace-by-break-id upsert runs in **one transaction** - no half-replaced board. |
| 10 | A scrape caught the board before spots were listed | An empty `spots` array is rejected (400); the board request stays `waiting` for the next pass. |
| 11 | Batch pricing vs the football MCP's 20 req/min cap | A 32-spot board ≈ 2 minutes of pacing; a 10-board batch ≈ 20 minutes. The hourly cadence must budget for it or boards go stale in the queue. |
| 12 | The harness is down when the break starts | The board page shows the data-age warning and the board's raw link. The app never pretends the pricing is current. |

**Harness-side data sources, verified live 2026-11-20:**
- Board inventory: `2weiX/breakdata` (`scan/` daily scans, `breaks.csv` per-break rows, `spots/<id>.csv`
  per spot). The payload contract above maps 1:1 from its columns (`seller` → `seller`, `product` →
  `product`, `boxes` → `boxes`, spot rows → `spots`); `mechanic` derives from `wn_format` +
  `wn_spot_type` (PICK_YOUR + TEAM → team boards, PICK_YOUR + CUSTOM → pick-your-own).
- `box_cost_cents`: from the football MCP's `box` tool (EU sealed basis, `v_box_basis`) per product and
  format — e.g. Chrome 2025 value €59.99, blaster €60.00 as of the last observation — falling back to
  the board's own box count × the seller's stated per-box price when the product has no basis row.
- Card values (`card_cents`): from the football MCP's `pc` per spot's player/set/parallel, paced at the
  MCP's 20 req/min cap (a 32-spot board ≈ 2 minutes of pacing).
- The pricing model itself ("breakwatch min(fair_retail,fair_sold) v3") lives on the Mac and stays there;
  this repo consumes its output through the ingest contract only.

## S11 · Create an eBay draft in one click 🔨 (sandbox keys registered 2026-11-22 — build now, cut over to production when the developer approval completes)
*As Dennis, I press one button on a card and an eBay draft appears in my Seller Hub, ready for photos and a final check.*

Sandbox credentials: `docs/EBAY_SANDBOX.md` (Cert ID in the local env only). The build targets the
sandbox endpoints first; the production cutover is an env-var swap plus a redirect-URL registration,
not a code change.

- [ ] Server-side eBay OAuth (user token, `sell.inventory` scope). Tokens are stored encrypted per user, refresh automatically, and are never sent to the browser. Keys live only in Vercel env vars: `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_RUNAME`.
- [ ] The draft uses the ePID when there is one, otherwise title + category 261328 + item specifics (player, team, year, manufacturer, set, card #, parallel, print run, auto, RC, graded).
- [ ] It never publishes. Draft only. A `listings` row is saved with the eBay id; the card status stays unchanged until Dennis publishes.
- [ ] Rate limits get retries with backoff. eBay errors are shown in plain words.
- [ ] Exposed as an MCP tool `create_ebay_draft` once S7 exists.
- [ ] **Account-deletion endpoint before any eBay data is stored.** The production keyset currently runs on an *exemption* ("I do not persist eBay data", set 2026-11-23), which is only true while the app stores nothing from eBay. Before S11 stores a token, listing id or buyer detail: build `/api/ebay/account-deletion` (GET: answer `challenge_code` with hex SHA-256 of challengeCode + verificationToken + endpoint URL as `{"challengeResponse": …}`; POST: verify `x-ebay-signature` via the Notification API public key (cache about 1 h), reply 200/204 immediately, then delete any stored data for that eBay `userId`/username). Then Dennis turns the exemption off and enters the endpoint URL + a 32–80 character `EBAY_VERIFICATION_TOKEN` in the eBay developer portal (Alerts & Notifications → Marketplace Account Deletion). Expect up to ~1,500 notifications a day; if the endpoint stays down 24 h eBay emails, and after 30 days the keyset becomes non-compliant.
- Reference: `YosefHayim/ebay-mcp` (MIT) for the OAuth and token-refresh patterns.

## S12 · Match cards to the eBay catalog ⏳
- [ ] For cards without an ePID: search eBay's catalog by year + set + player + card #, then pick the parallel using the name mapping in the Whatnot project (`ebay-catalog-parallel-mapping.md`).
- [ ] Shows the candidates for confirmation; never assigns one silently.

## S17 · Quick mass entry: a grid that resolves against the platform 🔜 P1 (from issues #4 #5 #6; reshaped by the owner 2026-11-24)
*As Dennis, I type "set, card number" and a word about the parallel/insert, row after row like in my Google Sheet, and the app resolves what I meant.*

**Owner reshape (2026-11-24):** the MCP-fed dropdown form is ON HOLD - the MCP is too slow for
keystroke-driven entry and Dennis does not want the platform's whole checklist front-loaded into
the app. What he wants instead is a **mass-entry grid that emulates his Google Sheet**.

- [ ] **Keyboard-first grid**: columns Set, Card number, Parallel/insert hint (free text). Tab/Enter moves like a spreadsheet; multiple rows in one submit.
- [ ] **Paste support**: paste a block of rows straight from the sheet (TSV/CSV lines) into the grid - the rows land as entries, ready to submit.
- [ ] **Lazy per-set resolution cache** (the no-front-load rule): when a set is first used, the app's server fetches that ONE set's checklist through the football MCP (Tailscale funnel + cc token) and stores it in a `checklist_cache` table; every later row in that set resolves instantly from the cache. No set is fetched until it is used; nothing else is front-loaded.
- [ ] **Resolution on submit**: each row matches against the cached checklist - exact (set, card_no, parallel hint) → the card is created with the platform identity (player, subset, parallel, flags); ambiguous (the hint matches several variants, e.g. 7+ refractors) → the row lands in a **review list** where Dennis picks the variant once per group; no match → created as free text, flagged unverified (the #6 free-text escape hatch).
- [ ] After every submit: a summary line - N cards created, N matched to the platform, N in review, N unverified - and the review list is one click, not a wall.
- [ ] The cache records which set version it came from (the MCP's checklist date) so a stale cache is visible; a refresh button re-pulls one set.

## S19 · The card-page pricing panel 🔜 P1 (owner request, issues #56 #57 #58)

*As Dennis, I click one pricing button on a card and see one honest number story: the last
SOLD price the platform knows, the platform's stored ESTIMATE (its two methods and provenance),
the three current eBay ASKS, and the PSA 10 (or its estimate) - and the button writes the
right one into the card's price, in euro.*

Consolidates the redundant buttons (#58) and makes the platform's estimate science visible
(#57) and the raw/PSA10 data on the card view (#56). The price source is market data for
every user (ruling of 14 Dec, price route). Sources in priority order:

- [ ] **Sold price (last resort today, real source when access lands):** eBay sold data has no
      first-party path (Marketplace Insights closed); the sold layer comes from the SCP
      nightly aggregates or ReefAPI/130point when wired. Until then the panel says "no sold
      price on file" rather than showing an ask as a sale.
- [ ] **Platform stored estimate:** the cc price database's `price_estimate` (two methods,
      tier-median and ladder-derivation; never mixed with real comps) via the cc-mcp `pc`
      tool - the app card resolves to a cc product by line-slug + year (the room-stats
      ingest pattern), the variant by card number + parallel. Display: the stored estimate,
      with the alt estimate beside it only where they differ by more than 2x (Option 3).
- [ ] **Live eBay asks:** the existing comps route (last 3 asks, converted to EUR).
- [ ] **PSA 10:** the graded column the cc data carries (G9/PSA10 per variant), else
      "no PSA 10 on file" - never interpolated silently.
- [ ] **The write:** exact-card asks -> comp; anything weaker -> estimate only; the cc
      estimate fills estimate_cents with source "cc-estimate" when eBay has nothing at all.
      All values in EUR at the daily rate (0.5.11 shape).
- [ ] One button, one panel on the card page; the research page keeps the deep view. The
      redundant second button goes away.
- [ ] Tests: tier ladder, EUR conversion, estimate-vs-comp write rules, cc pc reply parsing.

---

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


## S18 · Magic-link sign-in and password reset 🔜 P1 (owner request, issue #47)

*As Dennis, I enter only my email and get a link that signs me in - and if I forget the
password, I get a reset link instead of being locked out.*

- [ ] Magic-link sign-in: email-only entry on the login page -> `signInWithOtp({ email })` ->
      the emailed link opens the app signed-in (redirect URL registered in the Supabase
      auth URL config: the Vercel origin + localhost for dev)
- [ ] Password reset: "forgot password" on the login form -> `resetPasswordForEmail` -> the
      emailed link lands on a reset page -> `updateUser({ password })`
- [ ] Both flows coexist with the existing email+password sign-in
- [ ] Tests: an OTP-only account signs in; a password reset changes the password; a used or
      expired link shows a plain-word error

Supabase Auth provides both flows natively; the work is the two UI paths plus the redirect
URL config.

## 💤 Later: S13 Whatnot integration (selling side; board pricing is S16)

S13 note (owner, issue #23, 2026-12-04): an email-driven integration was rejected as too
much work per listing. The selling-side flow follows the S16 Whatnot-MCP scoping instead. · S14 link cards to the break they came from (from Dennis's break trackers)

---

## S15 · Scan photos to add cards 🔜 P1 (pulled up 2026-11-30, from issues #7 #8)
*As Dennis, I drop one or more card photos into the app, it identifies each card from the image, shows me what it found, and nothing saves until I say yes.*

**Provider ruling (owner, 2026-11-30):** the classifier must run on EITHER the Anthropic API
(what neonbinder's preprocess service uses — `claude-haiku-5-5`, effort low, strict-JSON prompt,
~$0.01-0.05/card) OR OpenRouter (vision-capable allowed models: GPT-6 family, GLM flash tiers,
Kimi k3 — verified live 2026-11-30 with an image call). The Anthropic CLI itself is NOT a
runtime API for the app (it is a coding agent, not an inference endpoint); "bind into the
anthropic cli" in practice means the Anthropic API key the CLI account holds. Both providers
speak the same image+text message shape; the build should abstract the client behind one
interface with the provider (and model) as config, so switching is an env var.

**License basis (the neonbinder grant, see External references):** code may be BORROWED from
`neonbinder/neonbinder-app` (MIT terms on the thread, credited). Credit both repos in the story's
module headers. Reference points verified in the clone:
- `services/preprocess/` — FastAPI crop/OCR/classify cascade (SAM crop, Vision OCR, Anthropic
  classify). Their `_call_model` shows the image+strict-JSON prompt shape; their Haiku 5.5
  eval (106/106 card-number reads at effort low) picked the model and effort we should default to.
- `apps/web/app/collection/final/intake/RealAddCardsTab.tsx` — the review-before-save intake UX
  ("the matcher proposes and explains, nothing saves until you say yes"), keyboard flow,
  idempotent per-pair saves.
- `apps/scanner/` — Mac sheet-fed scanner client (S15b candidate, separate story later).

Build order for this story:
- [ ] `lib/cardScan.ts` — provider-agnostic vision client: image (base64 or upload URL) in,
      strict-JSON card fields out (year, brand, set, subset, player, card number, parallel hint,
      RC/auto/patch flags). Provider = `SCAN_PROVIDER` env (`anthropic` | `openrouter`),
      model per provider. Retry on JSON-parse failure with the firmer reminder (their pattern).
- [ ] Next.js route `app/api/scan/route.ts` — accepts uploaded photos (client-side downscale to
      ≤5 MB base64), calls `lib/cardScan`, returns the candidate WITHOUT saving. Cost note:
      one call per photo side; the UI shows the provider+model used.
- [ ] The review step: reuse the intake-grid patterns from S17 — candidate card shown against
      the football MCP checklist (`pc`-style resolution), Dennis confirms or edits, THEN the
      add-card write happens through the normal S3/S17 path. Nothing auto-saves.
- [ ] Checklist matching: the scan's fields resolve against the platform checklist first
      (S17's `checklist_cache`), fuzzy match shown with confidence; a miss is a free-text card
      with the unverified flag, never a wrong match.
- [ ] Tests: JSON parsing, both provider adapters (mocked), downscale limit, no-save guarantee.

Environment: `SCAN_PROVIDER`, `ANTHROPIC_API_KEY` (already live, ~$195 unspent) or
`OPENROUTER_API_KEY`. Per-card cost lands at fractions of a cent on GLM flash, ~1-5 cents on
Haiku 5.5.

---

## S15c · Multi-card sheets: crop cascade + front/back pairing 🔜 P2 (from the owner's 2026-11-30 ask: "six fronts and the backs in one scan")

**Owner addendum (issue #24, 2026-12-04):** capture will often be a PHONE PHOTO of six
cards laid on a table (front sheet + back sheet), not only flatbed scans - perspective,
lighting and cluttered backgrounds are in scope. The projection cascade was tuned on
flatbed scans; phone photos may need the segmentation tier (the neonbinder BiRefNet/SAM
fallback exists for exactly this). Also confirmed: pairs arrive as 6 fronts + 6 backs and
the app must say which is which - the pairing rules cover it.

*As Dennis, I put six cards on the glass (or run a sheet through the scanner), drop one or two
photos, and the app finds every card, pairs fronts with backs, and shows me six candidates to
review — one photo batch in, six cards out.*

**Scope (borrowing contract per the neonbinder grant, credit in module headers):**
- [ ] Crop cascade — **the two approaches compose, they don't compete** (ruling 2026-11-30):
      **stage A, sheet-split** = the cowork's projection method (cut13/cut15 in
      `docs/reference/scan-pipeline-findings.md`): loose foreground mask, per-axis projections,
      deepest-gap boundaries, per-column row bands, physical size guards — built for N-up
      sheets of touching toploaders, pure OpenCV, runs on the harness CPU.
      **stage B, card-refine** = neonbinder's `cropper/tiered.py` classical geometry
      (components → merge → hull → minAreaRect → 4-line-fit → warpPerspective snapped to
      2.5:3.5; QC gates; frame-echo demotion) — built for finding the exact card boundary
      INSIDE a region and perspective-correcting it. The cowork's physical size check
      (2120–2700 × 1520–1940 px at scan resolution) is the guard BETWEEN the stages: a refine
      that leaves the plausible size falls back to the band, per the findings doc. BiRefNet
      (their 400 MB fallback tier) only enters if classical refine QC-fails on real scans —
      optional, later, and the only heavyweight piece we might ever need. Verification stays
      contact sheets + human eyes (the findings doc's rule); automated clip detection stays
      banned.
- [ ] Front/back pairing: one batch of N fronts + M backs pairs into min(N,M) complete cards
      by order and OCR-confirmed set/number agreement; unpaired extras stay as singles with a
      review note. Their scanner client (`apps/scanner`) is the reference for the pairing rules.
- [ ] Two reads per card: front read (player, team, parallel cues) + back read (card number,
      set year — where Haiku's eval scored 106/106). The candidate merges both reads.
- [ ] The review step is UNCHANGED from S15: same page, same editable forms, same confirm-then-
      save. Only the input changes: the queue becomes N candidates from one batch.
- [ ] Rate limits: the preprocess endpoint is a shared resource — per-user cap like the scan
      route's, and a batch cap (12 photos/request).
- [ ] S15b (the Mac sheet-fed scanner client, `apps/scanner` pattern) rides on this: same
      pairing + reads, just a different capture path. File separately when this story lands.

Environment/cost: the Anthropic/OpenRouter read is the same as S15; the crop cascade adds
compute that scales with area scanned, not cards — budget the hosting choice before the build.
The football MCP is not involved. Nothing auto-saves, ever.

Tests: multi-card split (a synthetic 3-up sheet image), pairing rules (order mismatch, odd
counts), merged front+back candidate, batch cap, the no-write guarantee carried over.

## S15d · MCP `scan_card` tool + cowork vision workflow 🔜 P1 (from the owner's 2026-11-30 ask)

*As Dennis, I hand my cowork agent a card photo (path, paste, or drop) and it identifies the card
and adds it — or shows me the candidate first — through the same machinery the app uses.*

**Two layers, deliberately separated:**
- [ ] `scan_card` as an MCP tool on the S7 endpoint (`app/api/mcp`): wraps `lib/cardScan.ts` —
      photo path/bytes in, strict-JSON candidate out, the same prompt discipline and schema as
      the app's route. Provider = `SCAN_PROVIDER` (the `cli` adapter makes this free on the
      subscription). Blocked only on the S7 endpoint going live (Supabase OAuth Server step).
- [ ] The cowork-vision workflow: the CLI agents can read images natively — so the documented
      workflow for a cowork is: read the photo, extract the fields (the MCP tool enforces the
      schema instead), resolve against the checklist (`pc` on the football MCP), then
      `add_card` on the inventory MCP, showing Dennis the candidate. Dennis has ALREADY run
      manual scan-6 sessions (front+back sheets via Claude cowork) several times — **capture
      his cowork's own summary of process and findings as the reference workflow** before
      formalizing, so the story encodes what actually worked, not a guess.
- [ ] Schema shared with the app: the same strict-JSON contract in one place (`lib/cardScan.ts`),
      both surfaces (app route + MCP tool) calling it.
- [ ] Review-before-save carries over: the tool returns the candidate; only an explicit add
      writes. For the cowork path the agent shows the fields and asks.

Tests: tool round-trip (mock scan), schema parity with the app route, no-write on scan.


---

## Feature-request intake (the ticketing surface, set 2026-11-24)

**Where to log:** a GitHub issue on `2weiX/nflinventory` — title + a line or two is enough. The
owner logs from his phone; the Mac cowork logs the same way; the harness agents triage. Issues are
the only intake — everything else (a Telegram message, a verbal request) gets filed as an issue by
whoever received it, so the queue has one address.

**How a request slots in (the operator's triage, same day):**
1. **Feature / design request** → a numbered story entry in this file (S-number), status 🔜, with
   the issue number cited (`from issue #N`). The story is the spec; the claim loop debates it only
   if the approach itself is contentious.
2. **Suspected bug** → `bin/claim "title" "falsifier"` in `discussion/claims/` — the overnight loop
   researches, challenges, adjudicates; a code change only follows a verdict (the bridge rule). The
   issue is closed with the verdict link.
3. **Question / decision needed** → answered in the issue by the operator, closed, and recorded in
   the claim or story it affected.

**The queue:** `docs/STORIES.md` is always the live development queue (stories with status); the
claims in `discussion/claims/` are the work-in-argument. An issue is never closed until its content
lives in one of the two. The `discussion/inbox.md` convention remains the loop's internal drain for
mid-debate questions — owner requests go through issues so they are never lost inside a round.

## External references (surveyed 2026-11-20, verified on GitHub)

**License rule: only MIT-licensed code may be copied into this repo. The repo is public and the
owner is identified in it — unlicensed repos are design references only, never code sources.**

| Repo | License | Relevant for | Borrow |
|---|---|---|---|
| `YosefHayim/ebay-mcp` | **MIT** | S11/S12 | OAuth 2.1 user-token flow, refresh handling, draft-creation patterns (already the story's named reference) |
| `jbwashington/ebay-mcp` | **MIT** | S11/S12 | eBay **listing automation** for Claude Code — a second reusable implementation of the draft path |
| `edvedafi/cardlister` | granted in writing (issue #1 thread, 2026-11-21: MIT reuse, credited) | S15/S10 | retired by its author; the successor `neonbinder/neonbinder-app` is covered by the **owner ruling of 2026-11-30**: the Nov 21 comment ("I also welcome the same sharing of that codebase ... open source forever") plus the author's Nov 22 confirmation ("oh yes good call. I will get a license files put in place") is a written grant on the same terms as cardlister - MIT reuse, credited, PRs welcome. The LICENSE file is a pending formality; the thread is the written record (same standard as the cardlister grant, whose repo also carries no LICENSE file). **Code source for S15/S10 now.** Photo scan with AI ID + review-before-save is the UX cardlister proved |
| `grailchaser`, `sports-card-inventory` | none | S15 design | photo scan with AI identification + a review-before-save step: the UX shape only, no code (asks filed, replies pending) |
| `grailchaser`, `mc-sports-tracker` | none | S10 design | card-show mode patterns: fast sale flow, offline tolerance |
| `ebay-project`, `cardlister`, `grailchaser` | none | S12 design | eBay sold-comp fetching and title/description templating ideas |
| `mc-sports-tracker` | none | S5 design | cost/fees/profit presentation |

The two MIT ebay-mcp repos are the shortcut for S11's build: they hold the OAuth/token-refresh and
draft-creation plumbing the story needs, so the implementation starts from working MIT code instead
of from the API docs. Everything else is a screenshot of someone else's UX.

---

# QA: Definition of Done (every story, every agent)

A story is **Done** only when all of these hold. Paste the evidence in `docs/HANDOFF.md`.

1. **Checks pass:** `npm test`, `npm run typecheck`, `npm run build`, all clean.
2. **Tests:** new logic (parsing, money, validation, permissions) has unit tests next to it (`lib/*.test.ts`).
3. **Database:** every schema change is a new numbered file in `supabase/migrations/` that is also applied to the project. Every new table has row-level security plus a two-user test. Supabase security advisors show no new warnings.
4. **Security:** no secrets in git (`git grep -iE "secret|service_role|sk-|EBAY_CLIENT_SECRET="` finds only docs and examples). Server-only keys never appear in `NEXT_PUBLIC_*` or client code.
5. **No data loss:** never delete or rewrite Dennis's existing rows in a migration. Destructive actions in the UI ask first.
6. **Works in a browser:** the changed screens were opened on the deployed preview at desktop width and at 375 px. Empty, loading and error states all show something sensible.
7. **Acceptance criteria:** each one ticked, with a one-line note on how it was verified.
8. **Docs:** README and the story's checkboxes updated. Any new environment variable added to `.env.example`.
9. **MCP contract tests (S7/S8):** every exposed MCP tool has a unit test for argument validation, the
    dollars ↔ cents conversion, and the unauthenticated 401 path. A tool renamed or added without
    updating `docs/MCP.md` fails review — the tool names are a contract.
10. **Ingest contract tests (S16):** the payload version is checked; a re-post of the same board id
    produces one board, not duplicates; a malformed board writes nothing (all-or-nothing); the
    `INGEST_TOKEN` path rejects a missing or wrong token.
11. **External-data traceability (S8/S16):** every value or board price carries its source
    (`football:pc`, `football:sold_rate`, `football:box_basis`) and an `observed_at` date. A value
    without a source is a bug, not a style choice.
12. **Discussion-loop hygiene (loop rounds only):** a round file's `model:` frontmatter matches the
    roster's declaration for its role, the round touches only `discussion/`, and
    `bin/gate-independence` passed. The loop never edits stories, app code or the database — its
    output is a verdict, and the verdict's evidence is what a story agent consumes.
