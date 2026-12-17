---
claim: C017-code-survey-fable-reads-the-whole-app-fo
round: 1
role: researcher
model: claude-sonnet-5-5
harness: claude-code CLI (Fable seat, dispatched by Ultron)
date: 2026-12-17
---

## Method

**Population.** `app/` (all 24 API routes, 14 pages, `.well-known`), `lib/` (non-test modules), `components/`, `supabase/migrations/` (0001-0016 plus `apply_0003_to_0006.sql`), `supabase/tests/`, `tools/` (the repo's own scripts, not the `tools/cropsheet/.venv` packages). Plus `.github/workflows/ci.yml`, `.env.example`, `next.config.ts`, and the existing claims C001-C016 (read for overlap).

**Commit and date.** Surveyed tree = `6980b1d85bbf5328b4d21e9d1e9eeca0d01b6765`. Survey date 2026-12-17.

**Read in full:**
- All of `app/api/**`.
- `lib/`: lotMcp, lotDraft, lotGuard, lotApi, lots, ebayServer, mcpGuard, rateLimit, ingestServer, ebayOAuthState, sheetRelay, salesSync, ebayAuth, ebayDeletion, mcpServer, mcpTools, ebayDraft, ebayCatalog, compsGate, inFlight, priceCore, values, fx, pricePanel, importer, importResult, entry, format, boards, scanHandler, scanJob, massActions, massRun, cardSave, valueHistory, sheetSplit, authHash.
- All 16 migrations, `supabase/tests/rls.sql`, `lib/rls.test.ts`, `lib/envExample.test.ts`.
- Pages and components: `app/import`, `app/lots`, `AuthGate`, `app/layout`, `app/auth/reset`, `ErrorTap`, `ValueHistory`, `EbayCatalogMatch`, `app/error`.
- Tools: `tools/rls_live_test.py`, `tools/board_sync.py` (the parts quoted below).

**Read in part:**
- `app/page.tsx` 1-260.
- `app/cards/[id]/page.tsx` 15-140 and 400-470.
- `app/boards/[id]/page.tsx` 1-100.
- `app/boards/page.tsx` 36-66.
- `app/scan/page.tsx` 790-830.
- `app/cards/[id]/research/page.tsx` 1-60.
- `lib/cardScan.ts` 225-426.
- `tools/checklist_sync.py` 1-40.
- `tools/board_pricer.py` 355-420.
- `lib/inventoryRow.ts`.
- For tests, only the lines quoted.

**Not read (coverage is NOT complete).**
- `app/scan/page.tsx` outside 790-830.
- `app/entry/page.tsx`, `app/ebay/page.tsx`, `app/sales/page.tsx` (grepped only), `app/cards/[id]/page.tsx` 140-400 (the form markup), and the rest of `app/page.tsx`.
- `lib/cardScan.ts` 1-225, pilePairing, sheetPairing, pairMerge, finalCut, parallels, scanReview, cardCopy, checklistProduct, ebayConditions, fingerprint, types.
- Python under `tools/cropsheet/`, `tools/board_pricer.py` outside 355-420, `tools/checklist_sync.py` past line 40.
- Test bodies beyond what is cited.

**What I did.** I read files only. I ran no git, npm, node or Python, started no service and made no network call. I wrote no file except this one. Every "check" below is a falsifier the owner or a story agent can run; I did not run any of them. A finding marked *(by reading)* rests on source text alone. Anything about the harness (nfl-mcp, cc-mcp) is *unverified*: the harness is not in this repo.

## Findings

Severity: **defect** = code does something wrong or unsafe; **gap** = missing guard, test or visible failure; **drift** = code vs docs/AGENTS/convention disagree. Order is roughly by impact.

1. **defect** `lib/scanHandler.ts:98` vs `:171`, `:51`; `lib/lotMcp.ts:16`; `lib/salesSync.ts:53`; `app/api/card-photos/route.ts:15`; `.env.example:24`.
   - `callHarnessTool` (pair_sheets, read_pair, split_pair_start/status/collect) posts to `${HARNESS_SCAN_URL}/mcp`. Five other callers post to `HARNESS_SCAN_URL` unchanged. `.env.example` documents the variable as the full endpoint (`https://<host>/cc/mcp`).
   - So for any single value of the variable, either the pairing/job calls hit `.../mcp/mcp` or the other five miss.
   - Tests use `fakeFetch` and never assert the requested URL.
   - Check: set `HARNESS_SCAN_URL=https://h/cc/mcp`, call `harnessPairFromEnv(env, spyFetch)({}, {})` and `harnessScanFromEnv(...)`; compare the two request URLs.
   - Unverified: which form the production env holds. `callHarnessTool` also omits the `accept: application/json, text/event-stream` header the other callers send.

2. **defect** `lib/mcpTools.ts:361-375` (set_status), `:322-358` (update_card `status`), `:385-413` (record_sale) vs `lib/lotGuard.ts:17-21`, `0011_lots.sql:57-74`.
   - The rule "a lot member cannot be sold or have its status changed on its own" is enforced only in browser code (`app/cards/[id]/page.tsx` `liveLotBlock`, `massActions.ts` `guardReason`).
   - The MCP tools have no lot check. The only DB trigger (`refuse_listing_for_lot_card`) guards `listings`, not `cards.status` or `sales`.
   - A Claude connector can sell or re-status a live-lot member. The later lot "mark sold" then writes a second sale for the same card. The unique index `sales_lot_note_unique` (0011:78) only blocks a second `lot:%` row, not an individual one.
   - Check: call MCP `record_sale` on a card whose `lot_id` points at a `draft` lot; it succeeds.

3. **defect** `app/api/lots/route.ts:18-29`, `lib/lots.ts:9,21`.
   - `card_ids` accepts `[]` (`every` on an empty list is true, and `0 === Set(0).size`). It also accepts `["a","a"]` (one row matches, `Set` size 1); the duplicate list is forwarded to the harness.
   - `MIN_LOT_CARDS = 2` is exported and used nowhere. `lotBlock` (in_stock only, not already in a lot) is not applied server-side. Only the UI gate `selected.size >= 2` (`app/page.tsx:269`) and `alert` (`:174`) exist.
   - Same gap as C012 R2 O2 / R3 "server-side refusal" (unresolved there).
   - Check: `POST /api/lots {card_ids: [], price_cents: 100}` reaches `draftLotViaMcp`. The harness side is unverified.

4. **defect** `lib/ebayDraft.ts:316`, `lib/lots.ts:21,28`, `lib/lots.ts:150-157`, `0011_lots.sql:4-5`.
   - A sold lot's members keep `lot_id`; the sold cascade writes only `status: sold`.
   - `createDraftOnce` refuses on `c.lot_id` alone ("in_lot", "Cancel the lot (or sell it)"). `lotBlock` says "already in a lot".
   - The comment at `lots.ts:27` says it "mirrors the database trigger", but the trigger (0011:63-66) checks `l.status in ('draft','listed')`. The app is stricter.
   - A card from a sold lot that returns to stock can never be drafted individually, and `cancelLot` refuses a non-draft lot (`lotDraft.ts:61`).
   - Check: card with `lot_id` of a `sold` lot and status `in_stock` -> `createDraft` throws `in_lot`.

5. **defect** `lib/massActions.ts:96-108`, `app/cards/[id]/page.tsx:124-130`, `0001_init.sql:85`.
   - `sales.card_id` is `on delete cascade`.
   - `planDelete` protects only `status === "sold"`, a live lot and a live draft. `Guards.saleCardIds` is loaded (`massRun.ts:39`) but only `planMarkSold` reads it.
   - A card with a sale row but status `in_stock` (reachable via MCP `set_status`, finding 2) is deleted without the override, and its sale vanishes.
   - The single-card Delete (`remove()`) has no guard at all. It cascades the sales, removes a member from a live lot (`lot_cards` cascade) and orphans an unpublished eBay offer. Its confirm text does not mention sales.
   - Check: add a sale, set the card back to `in_stock` via MCP, mass-delete without the override: the sale row is gone.

6. **defect** `app/import/page.tsx:149-164`, `lib/importResult.ts:24-30`.
   - Import undo counts only sales and listings. It deletes cards that are lot members (`cards.lot_id`, 0011:36).
   - The lot stays, with a draft offer on eBay, but fewer cards. The mass-delete path does guard `in_lot`, so the two delete paths disagree. C002 recorded the sales-cascade half only.
   - Check: import, put one imported card in a lot draft, Undo: card deleted, lot remains.

7. **defect** *(by reading)* `lib/importer.ts:168-173`, `app/import/page.tsx:18`.
   - `parseDate` and `cellText` use `new Date(String(v))` or a `Date`, then `toISOString().slice(0,10)` (UTC).
   - A non-ISO string such as `"Nov 28, 2026"` parses as local midnight, so in Europe/Berlin it becomes `2026-11-27`.
   - Check: `TZ=Europe/Berlin` and `parseDate("Nov 28, 2026")` returns `"2026-11-27"`. Whether `read-excel-file` returns UTC or local `Date` objects is unverified.

8. **defect** `lib/importer.ts:104-113`, `0002_comp_price.sql:5`, `0001_init.sql:46`.
   - `parseCents("1.234")` is 123 cents (a European thousands separator is read as a decimal point).
   - `parseCents("-5")` is -500. Negatives and values above 2^31 are not rejected, unlike `mcpTools.dollarsToCents` (negatives and >2e9) and `format.toCents`. `comp_cents` has `check >= 0`.
   - One bad cell fails the whole 500-row insert chunk with a database error that names no row (`app/import/page.tsx:130-131`), leaving earlier chunks in place.
   - Check: `parseCents("1.234") === 123`; import a sheet with a negative Price cell.

9. **defect** `lib/ebayDraft.ts:382-384`.
   - After a unique-violation on the draft insert, the "winner" lookup is `.eq("card_id", c.id).maybeSingle()` with no channel or status filter.
   - If the card also has an `ended` or `sold` listings row, `maybeSingle` errors, `winner` is null, and the user gets `save_failed` although the winning draft exists.
   - Check: a card with an old `ended` listing plus a concurrent double-draft.

10. **defect** `tools/rls_live_test.py:42-47,56,86-87`.
    - The default "user B" is `select user_id from ebay_tokens limit 1`. There is no `<> user A`, so with one connected account B can equal A.
    - The "own rows still readable" check only prints a count (`:87`), with no failure branch. A blackout, or a role that no `to authenticated` policy applies to, passes the "B cannot see A" checks vacuously.
    - `select auth.uid()` (`:56`) is the call 0007/0014 say custom roles cannot execute.
    - Check: run it with a single eBay-connected user; read `:86-87`.

11. **defect (probable; harness side unverified)** `lib/lotMcp.ts:35,45` vs `lib/ebayDraft.ts:118,345`.
    - Stored cents are EUR (owner ruling 2026-12-14). Single drafts convert EUR to USD with `eurToUsdCents`.
    - `draftLotViaMcp` sends `cents/100` as `price` with no FX step, and the lot offer lives on EBAY_US.
    - Already raised in C012 R2 O6 and R3 ("denomination must be explicit"); the shipped code does not state it.
    - Check: draft a single and a lot at the same stored price; compare the offer currency/value on eBay.

12. **drift** `lib/mcpTools.ts:230,16`, `lib/lotMcp.ts:3`, `lib/salesSync.ts:3`, `app/sales/page.tsx:102`, `app/page.tsx:176`, `app/lots/page.tsx:47`, `components/ValueHistory.tsx:59`, `lib/format.ts:4`, `AGENTS.md` ("Convert to and from dollars only at the edges").
    - The UI renders money as EUR (`format.ts:4`).
    - The MCP schema says "US dollars" and `dollarsToCents` converts with no FX step, so a connector's `$12.50` is stored as 1250 EUR cents.
    - Prompts say "in dollars"/"Value $" while showing EUR. `salesSync` says the harness returns dollars, and `sales/page.tsx:102` prints those as `€`.
    - AGENTS.md was not updated for the 2026-12-14 EUR ruling.
    - Check: grep `dollars|\$` in the cited files against `money()`.

13. **defect** `lib/mcpTools.ts:393`, `0001_init.sql:87`, `app/page.tsx:54`, `app/cards/[id]/page.tsx:424`.
    - `record_sale` without `sold_at` takes `current_date` from the database (UTC). `inventory_summary` takes care to roll the year over in the owner's zone (`yearInZone`, `:164`).
    - A sale made 00:00-02:00 Berlin time on 1 Jan is dated 31 Dec and missed by the new year's YTD.
    - The two UI forms default the date with `toISOString().slice(0,10)` (UTC), so a mark-sold at 00:30 local is dated yesterday.
    - Check: record a sale via MCP at 00:30 local on 1 Jan.

14. **defect (silent success)** `lib/lotDraft.ts:33-37,71-72`.
    - `releaseLot` awaits three writes (`cards.update`, `lot_cards.delete`, `lots.delete`) and checks none.
    - `cancelLot` has already deleted the eBay offer and item (`:68-69`), then returns `{ lotId }` and the route answers `ok:true` even if the lot row survives. The next cancel finds the offer gone (404 accepted), so it is recoverable, but the first answer is wrong.
    - Check: make the `lots` delete fail (RLS or FK); the API still answers `ok:true`.

15. **gap** `lib/cardScan.ts:279-282`.
    - `CHILD_SECRET_VARS` is a blocklist of 4 names. `SUPABASE_SECRET_KEY`, `INGEST_TOKEN`, `EBAY_CLIENT_SECRET`, `CC_MCP_TOKEN` and `OWNER_USER_ID` (all listed in `.env.example`) are inherited by the spawned Claude CLI and the crop service.
    - The CLI's tools are restricted (`CLI_DISALLOWED_TOOLS`, Read limited to the temp dir), so this is defense in depth. The CLI reads attacker-influenced card photos.
    - Check: `scrubbedEnv({SUPABASE_SECRET_KEY:"x"}).SUPABASE_SECRET_KEY === "x"`.

16. **gap** `supabase/tests/rls.sql:42,24`, `lib/rls.test.ts:57-67`, `.github/workflows/ci.yml`.
    - The cross-user read loop covers 9 tables. Not seeded or tested: `lot_cards`, `boards`, `board_spots`, `board_requests`, `board_buys`, `ebay_alerts`, `ebay_oauth_states`.
    - Nothing tests that `authenticated` cannot execute `ingest_boards` or `mcp_gate_take`, or that `set_card_price` honours RLS. The static test lists four policy names for the `auth.uid()` check.
    - CI runs only `npm test`, typecheck and build. The live `rls.sql` run is skipped without `RLS_TEST_DB_URL`, and no Python test is run in CI.
    - The `rls.sql` and README headers still say "migrations 0001-0013".
    - Check: delete the `boards` policy in a scratch DB; `npm test` stays green.

17. **gap / drift** `0013_ebay_hardening.sql:35-39` vs `0007`/`0008`/`0014:12`.
    - `ebay_alerts` policies use `(select auth.uid())`. 0007/0014 move every policy and default off `auth.uid()` because custom roles cannot call it. No later migration rewrites these.
    - The harness role (or any non-PostgREST path) reading `ebay_alerts` would fail.
    - Check: `grep -rn "auth.uid" supabase/migrations/0013* ` in policies; read as a custom role.

18. **drift** `0014_engineering_hardening.sql:1,7-9`, `0016_boards.sql:9,39`, `docs`/`rls.sql:2`.
    - The 0014 file calls itself "0013_engineering_hardening.sql", and its run command points at a file that does not exist. A separate `0013_ebay_hardening.sql` exists.
    - 0014 says it was "not applied by the agent that wrote it". 0016 defaults `user_id` to `public.request_user_id()`, which only 0014 creates, so 0016 fails on a database without 0014.
    - Whether 0014 is applied in production: unverified.
    - The 0014 composite-FK note (`:45`) leaves `cards.lot_id -> lots` cross-user attachable (known in-repo gap).
    - Check: `psql -f supabase/migrations/0013_engineering_hardening.sql` fails (no such file); `list_migrations` on the project.

19. **gap** `0016_boards.sql:66-76,135-142`, `lib/boards.ts:20`.
    - `board_buys` is keyed `(board_id, spot_idx)` and survives re-ingest, but `ingest_boards` deletes and re-inserts spots by array position.
    - If Whatnot reorders, adds or removes spots, a recorded purchase silently attaches to a different spot. A buy past the new end stays as an orphan and still counts in `settleBuys` (`boards.ts:160`).
    - Check: ingest `[A,B]`, buy idx 1, re-ingest `[B,A]`; the buy shows on A.

20. **gap (silent failure)** `lib/valueHistory.ts:26-33`, `lib/mcpTools.ts:242-249`.
    - Both wrap `db.from("card_values").insert(...)` in `try/catch`. supabase-js returns `{ error }` and does not throw, so the `catch` never runs and a failed history insert is dropped with no log.
    - Related to #37 in C014 (missing history writes), but this is a different path.
    - Check: make the insert fail (RLS or check); no log line, no message.

21. **gap** `lib/mcpTools.ts:425,434`.
    - `card_rollup` is read with `.range(0, 4999)` and no truncation flag. The profit `fetchAll` result's `truncated` is discarded (`.rows` only).
    - Unlikely at current size (C006), but the "partial totals" note exists only for the fallback path.

22. **gap** `lib/mcpTools.ts:40-53,99-103`.
    - `update_card` cannot clear a field: `null` and `""` are both read as "omitted", so a wrong `list_price`, `notes` or `ebay_epid` set through MCP cannot be unset through MCP.
    - Check: `update_card {card_id, notes: ""}` returns "Nothing to change".

23. **gap** `app/api/entry/route.ts:54,79-83`.
    - `choices` is silently cut to 500 (`slice`), while `rows` over 500 is rejected, so a client sending 600 choices loses 100 with `created: 500` and no error.
    - The insert has no idempotency: a retry of the same `rows` POST (timeout after commit) inserts the cards twice.
    - Check: POST 501 choices; POST the same rows twice.

24. **gap** `app/api/card-photos/route.ts:40-47`, `app/api/scan-feedback/route.ts:15-18`, `lib/scanHandler.ts:407-414,400`.
    - Photo save: `cardId` is only pattern-checked (36 hex/dash chars), not looked up in `cards`, and there is no size cap or rate limit. Feedback has no rate limit.
    - `collect` takes a job id that is not bound to the caller, and `start` accepts any positive `work_dpi` (the sheet path allows 150-2400, `:457`).
    - Ownership of jobs and photo paths is enforced, if at all, in the harness: unverified.

25. **gap** `lib/priceCore.ts:34,64-65`, `app/api/cards/[id]/comps/route.ts:35-36`.
    - **Already recorded in C016 (open).** Both parse `structuredContent ?? JSON.parse(text)`, then `.items ?? .results`; the cc-mcp `ebay_search` answer is prose plus `{tool, truncated}`, so a successful answer yields zero asks.
    - Code location: C016 cites `price/route.ts:44-47`, but at this commit the parse lives in `lib/priceCore.ts:34,64-65`. The pricing panel and `apply:"asks"` share it. No new evidence.

26. **drift** `AGENTS.md:25`, `README.md:18`, `docs/STORIES.md`, `tools/board_sync.py:26,176-203`.
    - AGENTS.md "Done means" points at "QA: Definition of Done in docs/STORIES.md", but STORIES.md is now a 12-line retired pointer. The Definition of Done exists only in `docs/archive/STORIES-2026-12-15.md:547`. README.md:18 repeats the stale pointer.
    - `board_sync.py migrate-stories` still reads `~/nflinventory/docs/STORIES.md` and PATCHes issue bodies. Pointed at the archive, it would overwrite the now-binding issue bodies.
    - Check: `grep -c "Definition of Done" docs/STORIES.md` is 0.

27. **drift** `AGENTS.md` ("Never publish anything to eBay... drafts only") vs `app/api/lots/[id]/publish/route.ts:1-3`, `lib/lotMcp.ts:49-53`, `app/lots/page.tsx:43`.
    - The app ships a human-confirmed publish path for lots through the harness. The rule reads as a rule for agents, but "eBay integration creates drafts only" is no longer true of the app. `ebayDraft.ts:2` still says "never calls publishOffer".
    - Owner question below.

28. **drift** `tools/checklist_sync.py:25`, `tools/board_sync.py:26`, `lib/ebayDraft.ts:94`, `.env.example:38`, `lib/envExample.test.ts:36-39`.
    - A hard-coded `/home/dennis/collectingcards` and `~/nflinventory` path in tracked tools. The "no tracked source file hard-codes a home directory" test scans only `app`, `lib`, `components` and four `bin/` scripts, not `tools/`.
    - `PHOTO_BASE_URL` falls back to a personal tailnet hostname in code, and `.env.example:38` ships it as an uncommented value, unlike every other entry.
    - Check: `grep -rn "/home/dennis" tools lib app`.

29. **gap (low)** `tools/board_sync.py:186,196`.
    - The GitHub token is passed as `curl -u <token>` argv, visible in `ps` on the harness for the call's duration. Other calls in the file use a header.

30. **gap (low)** `app/cards/[id]/research/page.tsx:25-27`, `app/api/ebay/auth/callback/route.ts:54`, `lib/compsGate.ts` (`handleComps`).
    - Research page: `await res.json()` has no catch, so an HTML 504 leaves `loading` true forever.
    - eBay callback: puts up to 120 characters of the upstream error text into the redirect URL (`ebay=error:<msg>`), and `EbayAuthError` messages embed eBay's `error_description` (`ebayAuth.ts:111`).
    - `handleComps` does not validate the card id as a uuid (the price routes do), so a malformed id echoes Postgres' own message with a 400.

31. **drift (low)** `lib/mcpGuard.ts:9-22` vs `lib/rateLimit.ts:10-30`; `lib/scanHandler.ts:315-335`; `components/ErrorTap.tsx:3-6`, `app/layout.tsx:105`.
    - `mcpGuard` re-implements the sliding window that `createLimiter` provides, and its sweep runs on every call once the map exceeds 1000 keys.
    - The `readBody` comment says it runs "after the rate limit passes", but the body is read first (it must be, to see `job.action`).
    - A debug banner (`ErrorTap`, "Remove once the dead-menu cause is settled") is mounted in the production layout.

## Not findings

- `/api/mcp` order of checks is sound: Origin, then token, then `getUser`, then the rate limit, then the capped body read (`route.ts:29-50`). Batches are rejected rather than truncated; `GET` and `DELETE` answer 405.
- `ingestDenied` compares SHA-256 digests in constant time and fails closed when `INGEST_TOKEN` is unset (`ingestServer.ts:12-19`). The owner id is validated as a uuid.
- eBay OAuth state is a hashed single-use server row bound to an HttpOnly browser secret, and a wrong secret still burns the row (`ebayOAuthState.ts:35-43`). `safeReturnPath` blocks `//` and `\` (`ebayAuth.ts:75-78`).
- AES-256-GCM with HKDF per purpose and a legacy fallback that never writes the old form (`ebayAuth.ts:38-66`).
- Account deletion: signature verified over the raw body, bad-`kid` cache, token row deleted last and only when every step succeeded, failure answers 503 and writes an alert row (`ebayDeletion.ts:80-131`).
- `set_card_price` makes the price write and its history row one transaction with SECURITY INVOKER (0015). `/api/cards/[id]/price` uses it and does not touch `comp_cents` from asks.
- `ingest_boards` is one transaction, granted to `service_role` only. `validateIngest` is all-or-nothing and caps boards and spots (`boards.ts:39-117`).
- Composite `(card_id, user_id)` foreign keys exist for every card-referencing table (0014:38-44) and are pinned by a static test.
- `mcpTools.dollarsToCents` rejects hex, exponent, negative and 3-decimal inputs. The `record_sale` claim-then-rollback handles the race and reports a failed rollback (`:399-410`).
- `massRun` and the card page use a per-row `updated_at` guard; `interpretUpdate` turns a zero-row update into a conflict message.
- `fx.ts` converts with BigInt, half up. `eurToUsdCents` and `usdToEurCents` are inverse-rounded and tested.
- `sheetRelay` allow-lists `docs.google.com/spreadsheets` and caps the export at 5 MB. `readCapped` and `readCappedText` count real bytes, not only `Content-Length`.
- `apply_0003_to_0006.sql` matches migrations 0003-0006 statement for statement. This was a comparison of normalised text, not a run.
- There is no `middleware`/`proxy` file. Every protected route checks the bearer itself; the client `AuthGate` is a UX gate only, and RLS is the real boundary.

## Open questions

1. **HARNESS_SCAN_URL shape (finding 1).** Is the production value the full `.../cc/mcp` endpoint or a base URL? One of six call sites is wrong either way. Which should change?
2. **Currency contract (11, 12).** Should MCP tool arguments stay "US dollars" while the database holds EUR cents? Decide the denomination, then align AGENTS.md, the tool schema, the prompts and the lot offer price.
3. **Lot membership rules (2, 3, 4).** Should `cards.status` writes for live-lot members be blocked in the database (trigger) so MCP and SQL writers obey too? Should a sold lot clear `lot_id`?
4. **Publish policy (27).** Is the lot publish route an accepted exception to "drafts only"? If so, AGENTS.md should say it and name who may call it.
5. **Migration state (18).** Which of 0013-0016 are applied to project `ngxfvhlbrhlqarpwavcf`? The unique draft index, `card_rollup` and `request_user_id()` all depend on it.
6. **nfl_mcp role and `ebay_tokens` (0010).** The policy `to nfl_mcp using (true)` exposes every user's encrypted refresh token to the harness role. That is fine with one owner, but the policy has no user scope. Is it acceptable once a second user exists?
7. **Delete policy (5, 6).** Should single-card delete and import-undo get the same guards as mass delete (sales, live lot, live draft)?
8. **Live RLS test (10, 16).** Should `tools/rls_live_test.py` and `rls.sql` be made to fail on vacuous passes, and should CI run `rls.sql` against a scratch database?
