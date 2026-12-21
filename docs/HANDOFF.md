## 2026-12-20 13:0x · Ultron (waves) · draft dialog, pricing precedence live, research findings filed
Status: main at 0.5.60 (06d2d3d), CI green, Vercel READY, 621 tests.
Shipped since 0.5.54:
- 0.5.55: the source badge lives on EST. PRICE only (the PRICE column and the card page show plain numbers).
- 0.5.56: the pc tool's #PCJSON# row block is parsed - the S27l precedence (price-store sold comp -> eBay asks -> cc estimates) was INERT until now because the pc reply was an unparsable table. The cc side emits the block (cc_query/_pc_json_block, yaml-cached scp console urls); parsePcReply reads it; planPcExactWrite fires only for real (sold) rows.
- 0.5.57-0.5.58: photo display chain fixed twice (the route queried cards under the anon key - RLS 404; then <img> tags cannot send auth headers -> signed 10-min photo tokens via /api/photo-token; the Bearer path stays). SCP links per #119 (search-products?q=player+cardnumber+set+/N+parallel+color; console urls win where the store knows the product). #119 closed, #106 closed, #109 status comment.
- 0.5.59: the cc pc call gets a 30 s budget (11 s through the funnel is normal); the cc truncate preserves the #PCJSON# block whole and the yaml slug lookup is cached (a cut block read as zero rows live).
- 0.5.60: S28a draft dialog - format (fixed/auction), price, duration (GTC or DAYS_n), Buy-It-Now (auctions), best-offer (fixed), quantity; the listings row records the real format; the one-click path unchanged. Reviewer-approved (auction payload = pricingSummary.price as START price, optional buyItNowPrice).
Owner actions pending verification: migration 0019 (estimate_source) applied?; "Update all comps" rerun after 0.5.59; the first auction draft live test.
Open threads for the next round:
- #122 S28b: drafts view - format/duration/BIN per row + eBay link per draft (filed, on the board Inbox).
- #108: lot creation reports "no connection" - diagnosis pointer posted on the ticket (reproduce with the two cards, capture the real eBay error, fix the wrapper).
- #109: candidate images in the ePID search - tracked; list/detail card images already shipped.
- Research (out-of-band repo ~/research-menshealth/2026-12-19): round-1 report delivered (402 KB, 1162 links); round-2 gap-fill (Exa/agent-reach deep pass) runs under systemd research-mh-round2, delivery cron 18:30 today.

## 2026-12-18 16:4x · Ultron (builder wave) · S27c: the import reads the real eBay listings via the Trading API
Status: Done, merged to main (PR #110), gates re-run by the parent (579 tests, 0 fail, build OK).
The full picture (live diagnosis 18 Dec): the owner's 31 active listings + 7 Seller-Hub drafts live in eBay's classic listing system; the Inventory API sees none of them (only 3 API-created items), and its unfiltered offers list 400s (errorId 25707) forever, because eBay validates the SKUs of every listing on the account and the classic listings carry card-number SKUs with dashes (RVA-FM, TD-5, ...).
What changed (0.5.39 namespace bump next): the import now has TWO sources in one run:
- Trading API GetMyeBaySelling ActiveList (IAF token header, compatibility level 1489 - REQUIRED, omission answers 14004; paginated 200/page) -> the owner's real live listings: ItemID, SKU, Title, price; linked by SKU round-trip, unknown SKUs become unverified cards.
- The inventory-API per-SKU pass now covers DRAFTS only (UNPUBLISHED/PUBLISHED-without-listing) - it is the only source for API-created drafts.
- Sources dedupe on external id / sku+card so nothing imports twice.
Caveat recorded: Seller-Hub classic drafts are in yet another eBay subsystem; if the Trading API cannot enumerate them, the import reports what it found rather than pretending.

## 2026-12-18 15:1x · Ultron (builder wave) · S6b: backup restore
Status: Done, merged to main (PR #105), gates re-run by the parent (572 tests, 0 fail).
What changed (0.5.36):
- POST /api/import/backup: accepts the JSON backup written by /api/export/backup and restores cards, listings, sales and value history.
- ATOMIC: migration 0017 adds public.restore_backup(p_backup jsonb) (SECURITY INVOKER, RLS-stamped) - the duplicate check and all inserts run in ONE transaction; any conflict or failure rolls everything back. The refusal names the first conflicting ids per table.
- The original ids and created_at are preserved. FK order respected (cards first).
- The inventory page gains an "Import backup" control with a confirm step.
OWNER ACTION: migration 0017 must be applied to the live project (dashboard SQL) before the restore endpoint answers; the merge CI ran it on the scratch database.

## 2026-12-18 14:3x · Ultron (builder wave) · S27b: the import walks inventory items, not the broken offers list
Status: Done, merged to main (PR #104), gates re-run by the parent (564 tests, 0 fail, build OK).
Diagnosis (live, 18 Dec): eBay's UNFILTERED GET /offer answers 400 errorId 25707 for this seller persistently, even with a clean inventory (three valid-SKU items, one draft offer, zero active listings verified via the Trading API). The per-SKU GET /offer?sku= works, and the inventory-item list works.
What changed (0.5.35): the import enumerates inventory items (pages of 100) and fetches offers per SKU; items without offers are skipped with a note; the unfiltered call is gone from the code path.

## 2026-12-18 13:2x · Ultron (builder wave) · S27: manage eBay drafts - edit and delete in the app
Status: Done, merged to main (PR #103), gates re-run by the parent (562 tests, 0 fail, build OK).
What changed (0.5.34):
- The drafts rows on the eBay page get Edit (inline price/title) and Delete instead of the dead "Open on eBay" link.
- updateDraft (lib/ebayDraft.ts): GET the offer, refuse anything not a draft on eBay (a published offer is ended in Seller Hub, never touched here), modify, PUT the full body; the local row's EUR price updates; the rate is never guessed.
- deleteOwnDraft reuses the release/delete path; ownership is checked on every action.
Evidence: binding spec issue #102 (owner report #101).

## 2026-12-18 12:0x · Ultron (builder wave) · S26/C024: confirm a catalog candidate from the listing itself
Status: Done, merged to main (PR #100), gates re-run by the parent (551 tests, 0 fail).
What changed (0.5.33):
- The candidate confirm button renders for EVERY candidate; listing-derived ones read "Use this ePID (from listing)" and carry the photo on the row.
- A listing-confirmed ePID appends a dated note on the card ("ePID confirmed from an eBay listing, not from the catalog"); resolved (catalog) confirmations stay unmarked.
- Save logic extracted to lib/ebayConfirm.ts, the row to lib/ebayCandidateRow.ts (plain element functions, testable without a DOM).
Evidence: discussion/claims/C024 (owner ruling 18 Dec: "we are just looking for a card LIKE my card").

## 2026-12-18 10:1x · Ultron (overnight sweep results merged) · S10 + S6 landed; design round 2 pending
Status: S10 (mobile-at-a-show + home-screen install) and S6 (CSV exports + full JSON backup) merged from the overnight sweep - both reviewer-approved, gates re-run by the parent (540 tests, 0 fail). Design round 2 (story/s24-design-round-2) built its changes but the reviewer loop stalled on criteria outside the builder's reach (signed-in visual verification + deploy checks are the parent's job); the parent verifies and merges it next.
Sweep log: /home/dennis/harness/overnight-sweep-2026-12-18.log. e2e probe: comps_refresh answered 42 priced asks for a test card (the C023 cc-mcp fix works live).

## 2026-12-18 · Claude (design) · S24 design round 2, reviewer fixes 2
Status: In progress (code + evidence done; NOT shipped)
Branch / PR: story/s24-design-round-2; no PR: this machine has no `gh` and no GitHub token, so open/merge, Vercel check and live /login smoke check are not done.
What changed: signed-in screenshots (9 routes x 2 sizes) in design-screenshots/round2/; per-route before/after gate counts in its README. Fixes found by that: `.stat` side stripe (side-tab finding) -> full tinted border; zinc-500 -> zinc-600 on tinted tiles (contrast); eBay drafts empty state no longer a card in a card; add-card sidebar sticky; text-pretty on two paragraphs; filter panel centred; breadcrumb no-wrap. Classes only.
Evidence: npm test 532 pass/0 fail/5 skipped, typecheck clean, build OK. Gate via `--cdp` on a mock-Supabase build: after 0 findings everywhere except one advisory (em-dash, money() placeholder in lib/). Before: 6 findings across 6 route/size pairs.
Open issues / next step: ship per AGENTS.md (PR, squash merge, Vercel status, smoke /login). Boards screenshot shows the empty state only (mock had no boards).
Anything Dennis must do: open/merge the PR or give the agent a token; then smoke-check live /login.
>>>>>>> d865ad5 (S24 round 2: signed-in screenshots, per-route gate counts, gate-driven fixes)

## 2026-12-18 · Claude (design) · S24 design round 2, reviewer fixes
Status: In progress (branch pushed, NOT merged)
Branch / PR: story/s24-design-round-2 (pushed, no PR opened; no gh or API token on this machine)
What changed: no code. Added design-screenshots/round2/login-{desktop,mobile}.png (1280 px and 375 px). Replaced the "no Chrome" README note.
Evidence: gate ran with IMPECCABLE_BROWSER set to a headless Chrome shell: `impeccable detect http://localhost:3124/` and `/login` exit 0; `--json` at 1280x800 and 375x812 on /login returns `[]` (0 findings). `/` redirects to /login when signed out, so only the sign-in screen is reachable without credentials. Login tap targets use `.tap` (min-h-10). npm test 532 pass / 0 fail, typecheck clean, build OK.
Open issues / next step: authenticated screens (inventory, lots, sales, boards, scan) have NOT been screenshotted or tap-checked visually. Merge, Vercel status check and live smoke check of /login not done.
Anything Dennis must do: open a PR and merge (or give the agent a token), then smoke-check the live /login; screenshot the signed-in screens. Stale lock /home/dennis/nflinventory/.git/config.lock blocks upstream tracking config (push itself worked).


## 2026-12-18 · Claude (design) · S24 design round 2
Status: In progress (branch ready, not merged)
Branch / PR: story/s24-design-round-2, no PR opened
What changed: markup/classes only (app/, components/, one `@theme` palette addition). New identity: navy `brand-*` + gold `foil-*` in app/globals.css; `.btn-primary`/`.input`/`.card`/`.label` restyled once so every page follows; new `.empty`, `.chip`, `.stat`, `.card-hover`. Header is a navy bar with a gold-underlined active tab, a breadcrumb strip (app › page, signed-in user) and a fixed 5-button bottom dock on phones (hidden from sm up; top nav scrolls sideways). Inventory: title + totals tiles, filter panel, phone tiles and table rows carry the front photo (lib/cardPhotos.ts, read-only; placeholder when absent), status chips, bold price, selected-row highlight. Guiding empty states: inventory (empty and filtered), lots, sales, boards, eBay drafts. No dark mode (app is light-only; kept consistent). Nothing in lib/, routes or logic changed.
Evidence: npm test 532 pass / 0 fail; npm run typecheck clean; npm run build OK; `next start -p 3124` served /login (sign-in form) and / (200). Gate: `impeccable detect <url>` cannot run here (no Chrome installed; exact error in design-screenshots/round2/README.md). File scan of app+components: before 0 findings, mid-way 1 (border-b-2 on a rounded nav pill, fixed), after 0. That scan is regex-only, so it is an undercount.
Open issues / next step: no screenshots or URL-gate run were possible; run both on a machine with Chrome before or right after merge. Check the thumbnails against NEXT_PUBLIC_PHOTO_BASE_URL in the live build.
Anything Dennis must do: none.


## 2026-12-18 00:5x · Ultron (harness, builder wave) · C022: Accept-Language on every eBay call
Status: Done, merged to main (PR #90), gates re-run by the parent.
What changed (0.5.26):
- lib/ebayDraft.ts (4 call sites) + lib/lotDraft.ts: every eBay Inventory-domain call now sends accept-language: en-US next to content-language. eBay's errorId 25709 "Invalid value for header Accept-Language." fires for requests that carry no such header (owner live report #83; public reports match).
- Tests assert the PUT and createOffer carry both headers.

## 2026-12-18 00:0x · Ultron (harness, builder wave) · C021: catalog lookup degrades on eBay's API refusal
Status: Done, merged to main (PR #81), gates re-run by the parent.
What changed (0.5.25):
- lib/ebayCatalog.ts: a Catalog API 403 no longer kills the lookup - it becomes a plain note ("eBay-side") and the keyword fallback runs. 401 still throws (reconnect path).
- Evidence: discussion/claims/C021 - with the same token on 17 Dec, Browse 200 / Taxonomy 200 / Catalog 403 errorId 1100 ACCESS on both marketplaces; the same endpoint answered 204 on 16 Dec; commerce.catalog.readonly is not mintable for the keyset. eBay changed the Catalog API's access, not us.
- The catalog path returns only if eBay restores access or the keyset gains the catalog scope (owner portal check pending).

## 2026-12-17 23:5x · Ultron (harness, builder wave) · C020: eBay scope fix
Status: Done, merged to main (PR #80), gates re-run by the parent.
What changed (0.5.24):
- lib/ebayAuth.ts: SCOPES gains https://api.ebay.com/oauth/api_scope (the catalog mint's scope); new invalid_scope failure kind.
- lib/ebayDraft.ts: invalid_scope answers a plain reconnect message instead of the wrong "server setting" text.
- Evidence: discussion/claims/C020 (owner live report 17 Dec: invalid_scope on catalog lookup; the stored grant of 13 Dec predates api_scope).
- OWNER ACTION: reconnect eBay once in the app so the new grant covers all three scopes.

## 2026-12-17 20:55 · Ultron (harness, builder wave via pipeline.py) · C018 + C019 landed from owner ruling "do them all"
Status: Done, both merged to main, CI green with the new database-backed CI.
Branches / PRs: claim/c018-scan-url (#76), claim/c019-rls-tests (#77), both review-approved (GPT-6 Sol, one fix round on C019) and gates re-run by the parent.
What changed (0.5.23):
- C018: one `harnessMcpUrl` normalizer in lib/ (accepts full-endpoint and base-URL shapes, appends /mcp exactly once); all six HARNESS_SCAN_URL call sites go through it; callHarnessTool no longer appends /mcp itself and now sends the accept header; new same-URL drift test would have caught the original split.
- C019: in CI a missing RLS_TEST_DB_URL fails instead of skipping (zero-SQL green runs are impossible); tools/rls_live_test.py refuses vacuous passes (only InsufficientPrivilege/FKViolation count as refusals, B's identity is read back after every switch, B must own cards, probe count asserted); supabase/tests/rls.sql covers lot_cards, boards, board_spots, board_requests, board_buys, ebay_alerts, ebay_oauth_states (alerts NULL-user visibility by design, ebay_oauth_states fully opaque, boards select-only); CI runs a postgres:17 service container, applies the shim + every numbered migration, and runs the live RLS tests there.
- Evidence: discussion/claims/C018 + C019 (owner ruling + fable advisory in C017); PR CI on #77 verified the migration step and the live RLS suite actually executed.

## 2026-12-17 20:00 · Claude (Cowork session, owner's card-scan-splitter skill) · S15 scan: reference reconciled with the harness results (spawn accepted, golden regenerated, rotation gate analysed)
Status: Done for the 4 points asked; the rotation gate on the harness is NOT solved by this (see next step)
Branch / PR: story/S15-golden-regenerated
What changed (reference and tests only; no program code, no app code, no harness code):
- `references/card-scan-splitter/tests/golden_manifest.json` regenerated with the code of main 87dc973 (`split_cards.py`, spawn, `--jobs 2`) on the Cowork machine. Against the old file: the same 17 pairs, the same counts, the same 172 rotations; 5 boxes moved by more than 1 px (the old file was made before `refine_all`). The one hand-corrected value is kept (pair 14 card 1 front = 2; the program gives 1), so the unchanged program gives exactly 1 rotation difference.
- `tests/compare_manifest.py`: prints for each rotation difference the orientation source and "FLAGGED for review" / "NOT flagged", and the two counts in the summary line. The gate (max 2) is unchanged.
- `SKILL.md` and `docs/scan-replication-guide.md` (section 3, section 9 A, new section 13): spawn is now part of the spec; what the expected file is; the analysis of the 9 differences.
Answers to the 4 points:
1. Tesseract here: 5.3.4 (leptonica 1.82.0). The same version as on the harness. Other parts here: Python 3.13, opencv-python-headless 5.0.0 with parallel framework `pthreads` (not OpenMP - this is why `fork` did not hang here), numpy 2.5.3, scipy 1.18.1, pillow 13.0.0, x86_64 with AVX512, 2 cores.
2. Golden regenerated and committed (above).
3. `compare_manifest.py` against the new golden: PASS with the spawn code (main) and PASS with the pre-spawn code (the same files with the `mp_context` argument removed). The two full 34-sheet runs are identical: equal `manifest.json`, equal per-scan data (boxes, fit, OCR words of all 4 rotations), 172 of 172 output images byte-identical. The spawn change alters no result.
4. Spawn change reviewed and accepted as it is on main. `process_scan` and `deep_front_ocr` are module-level functions and the scripts have the `__main__` guard, so `spawn` is safe; the cost is about 1 s start time for each worker. Contract unchanged: statuses, flags, JSON shapes and CLI arguments are as before.
Evidence: run A (spawn) and run B (fork), each 34 sheets, about 13 min on 2 cores; compare output for both: `17 expected pairs, 86 cards, 0 errors, 1 rotation differences (0 flagged for review, 1 not flagged)` / `PASS`.
Open issues / next step: the harness will STILL show its 9 rotation differences against this golden. The golden is the eye-checked rotation of each image, and a regeneration here gives the same rotations. Same Tesseract on both machines, so the probable cause is pixel differences between the OpenCV builds on fronts with little text (measured here: noise of 1 grey level on the front crops changes the orientation source of 7 of 86 fronts, makes 2 "not sure" and 1 sure of a wrong rotation). Run the new `compare_manifest.py` on the harness and paste its "rotation differs" lines here: FLAGGED differences are the designed behaviour (review page), NOT flagged ones are defects of the front rotation that need a program change in a separate task. Guide section 13 has the detail.
Anything Dennis must do (keys, settings, decisions): decide if the rotation gate counts only NOT flagged differences (my proposal), or stays at 2 of any kind until the front rotation is made robust.

## 2026-12-17 18:00 · Claude (Cowork session, owner's card-scan-splitter skill) · S15 scan: cause of the "measured engine took longer than 8 minutes" failure; corrected split_pair.py, job runner, page fix (0.5.22)
Status: In progress (reference programs tested on the Cowork machine; the page fix is unit-tested only; the HARNESS must still take the new files - see next step 1)
Branch / PR: story/S15-split-pair-dpi-fix, PR #72
What changed:
- `references/card-scan-splitter/scripts/split_pair.py`: `--dpi` takes ONE value for each file (`--dpi <a> <b>`; one value = both files); no DPI guess any more (no header DPI and no `--dpi` -> `status: "dpi_unknown"` after 1 s); the estimate runs only when a KNOWN DPI finds no card, tries only values that give a plausible flatbed size, and flags each card `dpi_estimated`; `seconds` in the result; `OMP_THREAD_LIMIT=1` for Tesseract.
- NEW `references/card-scan-splitter/scripts/pair_job.py`: job runner (standard library only): `start` / `status` / `collect` / `cleanup`; runs `split_pair.py` as a subprocess, stops it after 180 s, returns previews as base64.
- Page (`app/scan/page.tsx`, `lib/scanJob.ts`): the job flow shrinks the two sheets by the SAME factor and ALWAYS sends `work_dpi` (header DPI, else the Scanner DPI field, x that factor). New pure `jobPairWorkDpi` + 3 tests.
- `docs/scan-replication-guide.md`: sections 4, 5, 6, 8, 9 updated; NEW section 12 = the live failure and its cause.
Cause of the 15:53 failure (v0.5.21, `ebay 32.jpeg` + `ebay 33.jpeg`), reproduced with work copies made as the page made them: each file was shrunk until below 2.1 MB base64, so the two copies had different factors (367 dpi and 431 dpi); the page then sent NO `work_dpi` (`same ? ... : undefined`); the first `split_pair.py` estimated the DPI and tried 100-200 dpi on a 3000-4000 px image, which did not end in 170 s (a defect of the first version of the reference program).
Evidence (Cowork machine, 2 cores): work copies + `--dpi 367.3 430.7` -> ok, 6 cards, text_matches 5, 0 flags, 46 s; same copies, no `--dpi` -> `dpi_unknown`, 1 s; originals with header DPI -> ok, 55 s; 100 dpi pair with wrong `--dpi 600` -> ok, estimated 100, `dpi_estimated` on all 6, 122 s. `pair_job.py`: start -> running -> ok in 35 s, previews 2.97 MB base64, collect 924 x 1290 px, a job with `CARD_JOB_TIMEOUT_S=6` was stopped (no process left), start without DPI -> `dpi_unknown`. `npm run typecheck` clean; `npm run build` ok; `node --test lib/scanJob.test.ts` 9 pass. Full `npm test` on this machine: 0 fail, 26 cancelled in `lib/ebayDraft.test.ts` - the same 26 on unchanged `main` here, so CI is the judge. NOT run: anything on the harness; the page in a browser; the golden regression (`geometry.py`, `split_cards.py` unchanged).
Open issues / next step, in this order (issue #73 has the same list):
1. Harness: replace the WHOLE `scanref` copy with `references/card-scan-splitter/` of this commit (`geometry.py`, `split_cards.py`, `split_pair.py`, `pair_job.py`). Make `split_pair_start` pass `work_dpi` to the program (`--dpi <work_dpi>`, or `pair_job.start(a, b, work_dpi)`), and stop a job after 180 s (or use `pair_job.py`, which does it).
2. Harness, shell test before any app test: `python3 split_pair.py <ebay 32.jpeg> <ebay 33.jpeg> --out /tmp/t` (originals) must print `status: ok`, 6 cards, text_matches 5, in about a minute. Record `seconds`.
3. Acceptance test C in the app with `ebay 32.jpeg` + `ebay 33.jpeg`: 6 rows, front = `ebay 32.jpeg`, 0 flags.
4. Page, later: one upload request for each file at full resolution (the 2.1 MB limit makes the photos about 930 x 1290 px instead of 1500 x 2100 px); no per-file fallback after a failed job for a 2-file scanner drop.
Anything Dennis must do (keys, settings, decisions): nothing. Keep dropping 2 files (fronts sheet + backs sheet, same scanner setting, 600 dpi).

## 2026-12-17 · Claude Sonnet 5.5 · S15 job scan flow: Vitest suite (review fixes)
Status: In progress - BLOCKED on package files; Vitest suite written but NOT wired into `npm test`, gates NOT re-run
Branch / PR: ovn/s15-jobscan, local, not pushed
What changed: NEW `lib/scanJob.vitest.ts` (the brief's named cases, harness mocked at the fetch transport) and `vitest.config.mts` (includes only `lib/**/*.vitest.ts`, so node:test files are untouched). The earlier node:test coverage of the job flow stays.
Evidence: none new. In this worktree `package.json`, `package-lock.json` and `node_modules` are read-only mounts (EROFS on touch, `npm install -D vitest`, and `--package-lock-only`), so vitest could not be added and the suite has never been run. typecheck, `npm test` and `npm run build` were NOT re-run after this change; the 506-pass figure in the entry below predates the Vitest files.
Open issues / next step: on a checkout where package files are writable: `npm install -D vitest`, set `"test": "node --test lib/*.test.ts && vitest run"`, commit package.json + package-lock.json, then run `npm run typecheck && npm test && npm run build`. Expect to fix anything the first Vitest run shows (it has never executed); `lib/*.vitest.ts` must also pass typecheck (vitest types).
Anything Dennis must do (keys, settings, decisions): make package.json / package-lock.json writable for this worktree (or run the steps above elsewhere).

## 2026-12-17 14:30 · Claude (Cowork session, owner's card-scan-splitter skill) · S15 scan: replication guide + current reference code
Status: Done (documentation and reference code only; no app or harness code changed)
Branch / PR: story/S15-scan-replication-guide
What changed:
- NEW `docs/scan-replication-guide.md`: exactly how the working Cowork run does it (procedure, environment versions, result format, what to do for each status and flag, harness/app integration as a job, acceptance tests, rules). Section 1 lists why app v0.5.19 fails where the Cowork run works: the DPI is a manual page field (default 600, min 150) so a file of another DPI gives no boxes and the page uses the model path; sheets pair in drop order with no check; a pair with no shared words is merged; the model path turns the whole photo by the first card's turn; the harness copy of the skill is the 11 Dec version.
- `references/card-scan-splitter/` replaced by the current version: `geometry.py` has `refine_all` (5 start positions, fit check, retry below fit 45, flags `box_moved_by_retry` / `low_fit`); NEW `scripts/split_pair.py` (ONE pair of sheets -> one JSON result with statuses ok / no_cards / count_mismatch / layout_mismatch, DPI from the header or estimated, full-resolution upright crops + previews + contact sheet); NEW `tests/golden_manifest.json` (expected result for the 34 sample sheets).
- `references/scan-rebuild-plan.md` points at the guide.
Evidence: on the Cowork machine, 17 Dec: `split_cards.py` on the 34 sample sheets + `compare_manifest.py` -> PASS (17 pairs, 86 cards, 0 errors, 1 rotation difference). `split_pair.py` on 5 pairs, results in the guide section 9 (600 dpi pair 53 s on 2 cores; wrong --dpi 600 on a 100 dpi pair recovered by estimate; a non-matching pair reports text_matches 0; 6 vs 3 cards reports count_mismatch). NOT run: anything on the harness (its code is not in this repo and was not read); `npm test` (no TS/JS touched).
Open issues / next step: build guide section 8 on the harness (`split_pair_start` / `split_pair_status` job tools calling `split_pair.py` unchanged), switch /scan to it for 2-file scanner drops, then run acceptance test C. Read the scanner DPI from the original file header in the browser.
Anything Dennis must do (keys, settings, decisions): drop exactly 2 files per scan (one sheet of fronts, one sheet of backs of the same cards, 600 dpi). Move finished scans out of the scanner folder before the next session: the scanner restarts at `ebay.jpeg` and overwrites one half of an older pair. The harness needs the Tesseract binary.

## 2026-12-17 · Claude Sonnet 5.5 · S15 job scan flow (app half of guide section 8)
Status: In progress (not run against the live harness)
Branch / PR: ovn/s15-jobscan, local commit, not pushed
What changed: lib/scanJob.ts (header DPI, eligibility, rows, polling, collect-or-cut), lib/scanHandler.ts (harnessPairJobFromEnv + `job` body: start/status/collect, user from the session), app/scan/page.tsx (two sheet-like files -> job flow, label "Scanner pair processed by the measured engine", read_pair per row, collect on confirm, fallback to the per-file path on no_cards/count_mismatch/layout_mismatch or any job failure).
Deviations from the brief: (1) the two work copies share one request and Vercel caps a body at ~4.5 MB, so each is shrunk to 2.1 MB base64 (not 4.5 MB); work_dpi is sent only when both headers carry a DPI and both copies were scaled alike. (2) REVISED after review: a preview whose side reports turns_ccw != 0 IS rotated client-side (uprightRows), as the brief says. Risk: if the harness reports the turn it already applied, a nonzero turns_ccw double-rotates; check on the first live pair. (3) The scan rate limit now runs after the body is read, so job status polls (every 3 s) get their own 60/min window instead of eating the 20/min scan budget. (4) A row the owner rotated by hand skips collect (it would drop the rotation) and uploads the browser copy. (5) Tests use node:test, not vitest: vitest could not be installed here (node_modules/.bin is read-only, EROFS, also without the sandbox). (6) A failed collect now runs cutFinal on the original file with the job's box (front_file/back_file pick the upload), then the preview, per side.
Evidence: npm test 506 pass / 0 fail / 4 skipped, typecheck and build green. No live harness call was made.
Open issues / next step: acceptance test C (one 600 dpi pair end to end, time from drop to rows) on the live app.
Anything Dennis must do: nothing.

## 2026-12-16 · Claude (S16 harness agent) · S16 board prices from the harness: runner (tools/board_pricer.py)
Status: In progress - runner built and unit-tested; card values NOT verified against the real football MCP; npm gates NOT runnable in this worktree; not pushed, not merged
Branch / PR: ovn/s16-harness (committed locally only)
What changed: `tools/board_pricer.py` (reads ~/breakdata-clone, builds version-1 payloads, prices room via pricing_table, card_cents/max_bid_cents from the football MCP `breaks` table, pushes one board per POST, handles the request queue), `tools/test_board_pricer.py` + `tools/fixtures/board_pricer/` (real breakdata rows), `docs/INGEST.md` runner section.
Evidence: `python3 -m unittest tools.test_board_pricer` -> 15 tests OK. `npm test` / `npm run typecheck` were attempted and FAIL here for environmental reasons only: this worktree's `node_modules` is an empty read-only mount (`npm install` -> EROFS, also with the sandbox off), so every import of next / @supabase / @types/node is unresolved. This diff touches no TS/JS, so the result is unrelated to it, but the gates are UNVERIFIED for this branch. Run them where `npm ci` works (the S12/S16-app entries used a scratch copy under $TMPDIR).
Open issues / next step:
1. UNVERIFIED: the `breaks` response shape. `parse_breaks` (structuredContent rows, else a text table with a "team" column and a first "fair*" column) and the assumption that the fair value is EUR PER BOX were tested only against an invented response. A call to the real `breaks` tool was refused by the permission gate in this session and no FOOTBALL_MCP_TOKEN was provided, so nothing was fetched. Until someone runs `python3 tools/board_pricer.py --dry-run` with the token and confirms spots show non-null `card_cents` and `max_bid_cents` (and sane magnitudes against `room_cents`), treat card values as unproven. If the parser finds no rows the boards still go out with nulls and stderr says "none returned".
2. Fix parse_breaks/card_values to the real column names/units once seen, and replace the invented test response with a captured one.
Anything Dennis must do: provide FOOTBALL_MCP_TOKEN to the harness (or approve the `breaks` call) so the dry run can be checked; run npm test + typecheck on a machine with a writable node_modules.

## 2026-12-16 · Claude (S12 agent) · S12 Match cards to the eBay catalog (build)
Status: In progress - built and gated, NOT live-verified against eBay (no user token available to this agent); not pushed, not merged
Branch / PR: ovn/s12-catalog (not pushed)
What changed: lib/ebayCatalog.ts (query builder from checklist fields + the parallel naming table, title scoring, Catalog product_summary search, Browse item_summary search as the workhorse, catalog product resolve for title + aspects); POST /api/ebay/catalog (read-only, returns ranked candidates, never writes); components/EbayCatalogMatch.tsx (candidates with title, aspects, matched fields, "Use this ePID" button - only the click saves ebay_epid + ebay_catalog_title); card page shows it when the card has no ePID; inventory view gets a "No eBay ID (unmatched)" filter and a per-row "Find ePID" (grouped duplicates get the same ePID on confirm). Token: the stored refresh token minted with scope api_scope via the existing userAccessToken (no new credential path); refreshAccessToken/userAccessToken got an optional scopes argument, connection() is exported.
Evidence: npm test 433 tests, 429 pass, 0 fail, 4 skipped (new lib/ebayCatalog.test.ts: queries, scoring, ranking, Catalog 204, Browse grouping, full lookup with faked eBay incl. no-write and not_connected); npm run typecheck clean; next build succeeds (with .env.example public values). Environment note: this worktree's filesystem refuses symlinks, so `npm install` needed --no-bin-links and the build ran as `node node_modules/next/dist/bin/next build`.
Open issues / next step: (1) live check: with the owner connected, press "Find eBay catalog match" on one real card. The Browse call assumes the user token minted with api_scope is accepted by buy/browse (documented, not yet observed); the 204 catalog behaviour is the probe's. (2) Browse listings are only candidates if eBay attaches an epid; listings without one are counted and reported in a note. (3) Parallel names come from data/parallel-names.json; unreviewed entries may rank low.
Anything Dennis must do: try one card live after deploy.

## 2026-12-16 · Claude (S12 agent) · S12 Match cards to the eBay catalog
Status: Blocked on access to a user token (the binding user-token probe is UNTESTED; UI deliberately not built, per the brief)
Branch / PR: ovn/s12-catalog (not pushed)
What changed: tools/ebay-catalog-probe.mjs (the probe); docs/EBAY_SANDBOX.md corrected (catalog is not a public-data/app-token endpoint).
Evidence: the binding question (does production Catalog search accept the app's USER token?) is UNANSWERED. Only a client-credentials APP token was tested: production keyset, app token minted (200); taxonomy control call 200; Catalog `product_summary/search` and `product/{epid}` -> HTTP 403 `{"errorId":1100,"domain":"ACCESS","message":"Access denied","longMessage":"Insufficient permissions to fulfill the request."}`. The user-token variant could NOT be run from here: refresh tokens are encrypted in ebay_tokens behind the owner's RLS session and EBAY_TOKEN_ENCRYPTION_KEY, which this agent has not been given (and should not extract).
Gates (VERIFIED 2026-12-16 in a copy under $TMPDIR, because node_modules/.bin in the worktree is read-only: `npm ci` there): `npm test` 426 tests, 422 pass, 0 fail, 4 skipped; `npm run typecheck` clean; `npm run build` succeeds (with the public values from .env.example). The tree is unchanged apart from docs and the probe script.
Open issues / next step: run the untested user-token probe (or choose the fallback), then build the per-card lookup + "unmatched cards" inventory filter (owner rulings in the issue). Fallback if Catalog stays closed: Browse API / football MCP ebay_search keyword path from the brief.
Anything Dennis must do: run `EBAY_USER_ACCESS_TOKEN=<token> node tools/ebay-catalog-probe.mjs` with a freshly minted user token (or tell me to proceed on the keyword fallback); if the user token also gets 403, only then look at Catalog API access for the keyset; the app-token 403 alone does not show that. Gates (test/typecheck/build): see the verification line below.

## 2026-12-16 · Claude (S16 builder) · S16 board prices from the harness: app half (0.5.15)
Status: In progress (code, tests, docs done on the branch; not pushed, not merged; migration NOT applied)
Branch / PR: ovn/s16-ingest, committed locally only
What changed:
- Migration `0016_boards.sql` (additive): `boards`, `board_spots` (keyed by INDEX), `board_requests`, `board_buys` with RLS (owner reads boards/spots; NO write policy on them, only the secret key writes), plus `ingest_boards(p_user, p_boards)`: one transaction = upsert board by break id, replace spots, mark the request priced; executable by service_role only.
- `POST /api/ingest/boards` (Bearer INGEST_TOKEN, constant-time compare; unset token = 503; 401 / 400 with every reason / 413 / 500 "nothing written"; the whole push is validated first, all-or-nothing). `GET /api/ingest/requests` (waiting links) and `POST /api/ingest/requests` (harness marks one failed with a reason).
- `lib/boards.ts`: version-1 validation, effective ask (.20), edge, buy flag, board ratio, stale warning (2 h; 15 min for volatile boards), list scope (upcoming/live only, owner ruling), link parsing. UI: `/boards` (paste link -> waiting request, list with ratio/flags/last priced) and `/boards/[id]` (sorted by edge, unpriced label, random-team label, data-age warning, "I bought this spot", refunded/never-ran on cancelled boards). Nav entry "Boards".
- Payload extras beyond the body's example (all optional, still version 1, in docs/INGEST.md): `status`, `volatile`, `classification`, `discount`, spot `product`, spot kind `division`.
- `docs/INGEST.md`, `.env.example` (INGEST_TOKEN / OWNER_USER_ID documented with no value), `tools/ingest_sample.mjs`.
Evidence: in a scratch copy of the tree (this worktree's node_modules is an empty read-only mount): `npm test` 457 tests, 453 pass, 0 fail, 4 skipped (DB tests need RLS_TEST_DB_URL); `npm run typecheck` clean. NOT run: `npm run build` (the scratch copy cannot resolve a symlinked node_modules under Next), the migration SQL against a Postgres (no psql here; read it before applying), the sample script against a live app.
Open issues / next step:
- The sample script is in `tools/`, not `scripts/` as the story says: `scripts/` is a read-only device mount in the builder sandbox. `git mv tools/ingest_sample.mjs scripts/` if wanted (update the path in docs/INGEST.md).
- Max-bid fallback margin when the harness sends no `max_bid_cents` is a guess: 2.00 off the room price (`FALLBACK_MARGIN_CENTS`).
- "Profit" does not exist yet (S14): the board page shows spend per board. A bought spot on a cancelled board is never spend (confirmed refund or not); unconfirmed ones show as "Refund outstanding".
- Review fixes (same day): boards list now orders by `priced_at` desc (was `starts_at`); refund accounting fixed as above. Gates re-run with node_modules copied from the main checkout: `npm test` 453 pass / 4 skipped, typecheck clean, `next build` OK. Still NOT run: DB/RLS tests with 0016 applied and the live sample push (no psql, no RLS_TEST_DB_URL, no Supabase secret key or INGEST_TOKEN in this sandbox; a Supabase branch would be a paid action). `scripts/` is still a read-only sandbox mount, so the sample script stays in `tools/`.
- Run the sample script against a preview/local app with a real INGEST_TOKEN, then paste a link on /boards first to watch waiting -> priced.
Anything Dennis must do: (1) apply `0016_boards.sql` (additive); (2) set `INGEST_TOKEN` (value in the orchestrator's scratch note `~/.hermes/cache/scratch/claude-1000/S16_INGEST_TOKEN.note`), `OWNER_USER_ID` and `SUPABASE_SECRET_KEY` in Vercel production, and `INGEST_TOKEN` in ~/.hermes/.env; (3) the harness side (post after hourly pricing, poll /api/ingest/requests) is not in this repo.

ovn/s12-catalog

## 2026-12-16 · Ultron (harness) · S19 pricing panel + naming table + design gate (0.5.14)
Status: Done (merged, CI green, deployed)
Branch: main (ovn/s19-pricing-panel merged; builder ran in a worktree)
What changed:
- The card page has ONE pricing panel: sold row ("no sold price on file" until a sold source is wired), the cc platform estimates (strict + relaxed, display-only, regenerated on load), the three live eBay asks in EUR, and the PSA 10 row from the cc data. The redundant second button is gone.
- Tap-to-write: a sold comp writes Price (comp_cents), an estimate writes Est. price (estimate_cents); every write commits with its card_values history row atomically via the new set_card_price RPC (security invoker, caller's RLS).
- The public parallel naming table: data/parallel-names.json + lib/parallels.ts, seeded from the cc catalog's subset normalization + odds data; ground rules per the owner: the color identifies the rarity (gold = /50), "Gold Wave Refractor" is the correct name, "Gold Geometric Refractor" stays its own parallel.
- Migration 0015_set_card_price.sql added.
- Design gate: Impeccable (slop detector + critique/audit) installed and committed; the login divider contrast fix (2.6:1 -> AA).
Evidence: npm test 415 pass / 0 fail on main, typecheck clean, build green, CI success on the merge commit, Vercel production deploy Ready and aliased.
Open issues / next step: migration 0015 must be applied in the Supabase dashboard (SQL editor, paste supabase/migrations/0015_set_card_price.sql) before the panel's write button works; until then the panel reads fine and the write returns a database error.
Anything Dennis must do: (1) apply 0015 in the dashboard; (2) the visual pass on iPhone + tablet (only he can sign in) - report anything broken at 375 px / tablet widths.
## 2026-12-15 · Ultron (harness) · merged the build wave into main (0.5.13)
Status: Done (merged, gates green on main)
Branch: main (the five builder branches merged locally; builders never pushed)
What changed (the five workstreams):
- eBay integration: lib/ebayDraft.ts (draft -> offer via the eBay API, withDeadline timeouts, retry-5xx, in-flight lock so two concurrent calls for one card make ONE offer, insert-race adoption), lib/ebayOAuthState.ts + migration 0013_ebay_hardening.sql (server-side single-use OAuth states, HttpOnly cookie pair, RLS no-client-access), app/api/ebay/auth/* routes, tokens table.
- eBay hardening: per-call deadlines everywhere, the caller's own abort is never masked as an eBay failure, token-renewal timeouts surface as timeouts (not "renew your connection"), the draft flow validates price BEFORE the fx call (null-price card is a clean 422, was a 500).
- Mass actions: bulk select + bulk state changes on the inventory list, mass edit/delete with the audit trail the board story asked for.
- S20 save-stays + S15 scan backlog hardening + eng hardening: shared rate limiters (lib/rateLimit.ts) on the comps MCP gate (user and global), migration 0014_engineering_hardening.sql (composite (card_id, user_id) FKs, every user_id default switched to public.request_user_id(), spawn-based exec, MCP limits).
- After the merge I fixed what the builders left inconsistent: the duplicate 0013 migration number (engineering hardening -> 0014), the OAuth-states RLS policy gap, comps-route tests rewritten for the gate's bearer flow, and the draft tests for the server-side OAuth states.
Evidence: npm test 365 pass / 0 fail on main, typecheck clean, build green.
Open issues / next step: real eBay sign-in end-to-end needs the RuName + keyset env vars in Vercel (S11 follow-up); the mass-delete flow deserves a manual click-through before the owner relies on it.
Anything Dennis must do: the usual Vercel env check (eBay RuName/keyset for the OAuth flow to work in prod); nothing else.

## 2026-12-15 · Claude (WP7) · final card photos cut from the ORIGINAL file (0.5.12)
Status: In progress (code and tests done; install, build, package-lock and real-scan check still BLOCKED, see below)
Branch / PR: ovn/wp7-final-photos, committed, not pushed, no PR
What changed:
- lib/finalCut.ts (+ finalCut.test.ts, 6 tests): pure recipe for cutting one card from the original: box scaled by original_width/work_width, rotated upright by the measured angle (ccw = negative canvas angle), then turns_ccw x 90, in ONE resample. A shape mismatch (>1 % axis skew) or incomplete box returns a `final_photo_unavailable: ...` flag, never a made-up crop.
- app/scan/page.tsx: paired cards get `finalFront`/`finalBack` cut from the original via `cutFinal`; unpaired cards keep one row each (not lost, not doubled) with a final photo cut at turns 0. storePhotos sends the final photos; thumbnails only for rows without one (old path, WP8).
- lib/pairMerge.ts `mergeBackAuthority`: the BACK read is authoritative for year/brand/set/player/number, the front only fills empty fields, a conflicting front read adds a `read_mismatch` flag. 2 regression tests. docs/scan-algorithm.md updated.
Evidence: earlier run: npm test 220 pass / 0 fail, npm run typecheck clean. NOT done in this session: `npm install` (EROFS: node_modules is a read-only mount), `npm run build`, the package-lock.json root-version fix (file is a read-only mount too; root version is still 0.5.3 vs package.json 0.5.12), and a real two-sheet scan (no browser/harness here), so full-resolution and upright output remain unverified.
Open issues / next step: on a writable checkout: `npm install` and commit the package-lock.json version bump (0.5.3 -> 0.5.12, two spots at the top), `npm run build`, then drop a real two-sheet scan and check a stored final front and back photo is full-resolution and upright.
Anything Dennis must do: (1) run the steps above or give a session with writable node_modules and package-lock.json. (2) SECURITY: the Vercel OIDC token in .env.local was exposed to an agent session; treat it as compromised and revoke or rotate it in Vercel (an agent cannot do this). .env.local is git-ignored and was not committed; the value is deliberately not recorded here.

## 2026-12-15 · Ultron (harness) · board doctrine flip: the board is the single bookkeeping surface
Status: Done (docs commit, pushed)
- MIGRATED: all 20 story sections from STORIES.md into their issue bodies (binding-spec footer appended, all 200). Verified #14.
- RETIRED: docs/STORIES.md -> docs/archive/STORIES-2026-12-15.md; the live file is an archive pointer.
- AGENTS.md doctrine rewrite: PENDING OWNER APPROVAL (write was approval-gated and the prompt timed out) - the "start of every turn" still says read STORIES.md; the retired file's pointer text redirects readers meanwhile.
- TOOLING: tools/board_sync.py board-sync implemented (mechanical rules only: new open issue -> Inbox row, closed -> Done, open-in-Done -> Inbox; curated columns never auto-moved). First run corrected #59/#60 to Inbox.
- CREDENTIAL: one classic token (project+repo) now drives board + issues + git (owner decision; excess scopes flagged to the owner).
- STORIES.md gaps that carried into tickets: S13/S14 story sections were NEVER written in STORIES.md - issues #22/#23 carry only the intake text; their story text is a triage work item.
Anything Dennis must do: approve the AGENTS.md edit (in chat), nothing else.

# Handoff log

Newest entry first. Every agent adds one entry at the end of its turn (format in `AGENTS.md`).

## 2026-12-14 · Hermes GLM-flash · comps in EUR + the estimate ladder (0.5.11)
Status: Done (prod READY b8b6cca)
- CURRENCY: comps are now recorded AND shown in EUR. The price route and the research comps route convert the fetched USD asks at the daily reference rate (lib/fx usdToEurCents, half-up like the harness's Decimal; rate + date named in every reply); the rate is refused, never guessed (503 with a plain message).
- ESTIMATES (owner request): the price button walks a ladder - exact card -> set (player + set + year, any parallel/number) -> player + year. The first tier with asks wins; an exact match writes comp_cents (estimate only if empty); a relaxed match writes estimate_cents ONLY, never comp_cents, and the value-history source says comps-set / comps-player so the audit trail shows it is not a comp for the exact card. The button's message names the tier and the query. Exhausted ladder = a plain "no asking prices even relaxed" error.
- Both routes cache the converted comps in ebay_comps_cache, so the research page and the card button show the same numbers.
Anything Dennis must do: nothing.

## 2026-12-14 · Hermes GLM-flash · price pulls are market data for every user (0.5.10)
Status: Done (prod READY f65b9e3)
- OWNER RULING (chat): card prices can be exposed to ANY user of the app, just like to the coworker and the telegram bot. The 0.5.9 button rode the harness's single-user DB session (NFL_MCP_USER_ID) and answered "card not found" for every other account - that is retired for the PRICE path.
- NEW SHAPE: /api/cards/[id]/price reads the asking prices on the application credential (cc-mcp ebay_search, user-independent, like the research page) and writes comp/estimate/value-history through the signed-in user's own RLS. Works for every account's cards. Harness comps_refresh stays for the cowork/bulk path with its C010 bulk no-overwrite rule; its single-card overwrite arg remains (harness commit).
- Note: comps are USD asks stored raw (converted nowhere) - the euro ruling's application to comps is an OPEN owner question, restated in the route's reply note.
Anything Dennis must do: nothing.

## 2026-12-14 · Hermes GLM-flash · pricing on the card page (0.5.9) + comps env gap closed
Status: Done (prod READY 3a2bd4a; harness service restarted; live-tested on one card)
- OWNER REPORT: research page said "eBay search is not reachable" (CC_MCP_URL/CC_MCP_TOKEN were missing from the Vercel env - funnel verified working from outside, then both vars added via the CLI and the deploy picked them up). Owner request: pricing on the MAIN card page, "click a button, update price".
- NEW: card page "Update price from eBay" -> POST /api/cards/[id]/price -> harness comps_refresh {card_id, overwrite:true}. overwrite (single card only) = the owner's explicit click: fetched median replaces the stored comp, an empty estimate gets filled, card_values logs source "comps". Bulk path keeps the C010 no-overwrite rule. The research page keeps the per-comp "use as comp / est." buttons (0.5.8) and now reaches the MCP.
- LIVE-CAUGHT: the second comps_refresh of any card crashed with UniqueViolation on ebay_comps_cache_pkey - fixed with on-conflict upsert (harness commit, service restarted). Live verification: Ashton Jeanty #100, stored 1999 cents, current median 1999 from 38 asks, delta 0.
- RULES: the harness MCP serves ONE configured user (NFL_MCP_USER_ID); a card from another account answers "card not found" from the button - the research page path (cc-mcp ebay_search) is user-independent. Values are euro; eBay asks are USD converted at display only - NOTE: comps_refresh stores the RAW USD median in cents; the euro ruling does NOT yet convert comp prices. Open question for the owner: convert comps at the fx seam or keep raw?
Anything Dennis must do: hard-refresh a card page and try the button (header must read 0.5.9).


## 2026-12-14 · Hermes GLM-flash · scan fix: the pair request was over the edge cap (0.5.7), from the owner's PDF report
Status: Done (merged to main as c91138c; Vercel production READY on it; header shows 0.5.7)
Symptom (owner's PDF printout, 22:43): two geometry sheets (ebay 1.jpeg 6 backs, ebay.jpeg 5 fronts), every row "geometry · NN% sure" with ALL fields empty, "Pairing failed." at the top, no read, no checklist match, no rotation.
Root cause (one bug): the client's pair request posted BOTH geometry replies WHOLE - including every card's crop image_b64. Two 600-dpi sheets (~3 MB photo each, 6 crops each) exceeded the ~4.5 MB request cap; the edge killed the request with a bare non-JSON reply; the client's `json.error ?? "Pairing failed."` rendered the generic text; read_pair never ran (scan_diag.log has the two mode=geometry lines at 21:43 UTC and NO read_pair line after, unlike the healthy 14:54 run); so nothing was identified, nothing paired, and the measured turns never reached a read.
Fix: slimSheetForPair (lib/sheetPairing, client-safe - scanHandler imports node:child_process and cannot be imported by a client component; the build caught that) strips each card to index/box/words/chars/ocr_deep and keeps mode/dpi/width/height - exactly what scanref_pair.py reads, whose contract says the inputs come WITHOUT image_b64. The route 413s an oversized pair body with a real message. The client names the HTTP status when the reply is unreadable ("Pairing failed (HTTP 413).").
LESSONS: (1) the 4.5 MB cap bites on INTERNAL follow-up requests too, not only the initial upload - any client-to-route POST that assembles prior replies must slim them; (2) "Pairing failed." with no HTTP status was the bare-non-JSON tell; generic fallbacks must name the status; (3) grep client imports of server modules when adding helpers to lib files - the Turbopack external-module panic names the page but not the cause.
Gates: typecheck clean, 208/208 tests (3 new: slim keys/order, raw-vs-slim size reproduction >4.5 MB -> <100 KB, no-throw on reader-result replies), build ok, prod READY c91138cf.
Open: the underlying reads for THESE two photos are untested (the run died before any read); if the reads then fail or misrotate, that is the next diagnosis, on fresh evidence - do not assume this fix covers what he saw after the shapes start arriving.
Anything Dennis must do: re-run the same two photos on /scan (v0.5.7 in the header); a stale tab needs a hard refresh first.

## 2026-12-14 · Hermes GLM-flash · currency ruling landed: bookkeeping is EUR, FX at the eBay edges (0.5.6)
Status: Done (merged to main; gates 205/205 tests + typecheck + build; deployed via push)
What changed (owner ruling in issue #49: "all in euro, fx rate daily if need be from bundesbank"):
- HARNESS (~/harness/nfl-mcp, tests 64/64): `fx.py` fetches the daily EUR/USD reference rate
  (Bundesbank BBEX3 first - it resets connections from this box - then the ECB eurofxref XML,
  then the Frankfurter API, which is the same ECB data; cached daily to ~/.hermes/cache/
  fx_eur_usd.json; a broken feed can never become the bookkeeping rate (0.5-3.0 sanity band);
  total failure falls back to the last cached rate marked stale; nothing cached = loud error).
  Edges wired: ebay_draft_from_card and ebay_draft_lot convert the EURO price to the USD
  offer value and return `fx` ("euro 50.00 at 1.084 (2026-12-14, frankfurter-ecb)");
  ebay_import_sales converts USD sold items to EUR cents in place (`fx.converted_items` in the
  reply; EUR items pass untouched); tool descriptions now say euro. The lot's stored price and
  every sale row stay EUR cents - mark-sold needs NO conversion (it books the euro lot price).
- APP (0.5.6): money() displays EUR (de-DE); lib/fx.ts mirrors the rate chain (one fetch per
  draft, never cached, never guessed - the draft refuses with a plain message when no source
  answers); buildOffer takes the converted USD cents from createDraft; sales-sync review list
  labels euro. The CSV export and all stored cents are unchanged - only the LABEL changed, so
  no data migration (historical cents are read as euro per the owner's ruling).
- NOT converted on purpose: comps/market-data display stays whatever the source returns; the
  eBay marketplace stays EBAY_US/USD (a move to EBAY_DE would be a separate product decision).
Open issues: #49 closed by this ruling; the rate's staleness is visible in every draft reply.
Anything Dennis must do: nothing.

## 2026-12-14 · Hermes GLM-flash · full-repo audit (two independent checkers) + fix round merged as 0533f99, deployed 0.5.5
Status: Done (merged to main as 0533f99; Vercel production READY on it, header verified live)
What changed:
- AUDIT: two read-only checkers (Claude Sonnet 5.5 CLI + GLM-flash subagent) swept the full repo at 45c3571 against the written brief (security/RLS, money paths, no-write guarantees, cross-story, spec drift, test honesty). Reports: ~/.hermes/cache/scratch/audit_checker_claude.md and audit_checker_glm.md. Combined: 8 majors, minors/notes triaged into issues #49-#52 (grouped by subsystem; older #43-#46/#48 already cover some classes - check those before filing more).
- MAJORS FIXED on story/audit-fixes (commit 3bb5271 + review round 8d-8f- in 0533f99): fingerprint route gated behind the session (lib/fingerprint.ts); harness adapters carry the harness's own error text (string/{message}/result.isError) with route-leg tests over the REAL adapters; scan review double-save guard (per-id in-flight set); front/back merge by reader card INDEX on both model and geometry paths (the filtered-position bug, again); strict money parser at every UI edge incl. ValueHistory (EU comma-of-2 = cents, negatives/>2 decimals refused); header version single-sourced from package.json (AuthGate imports it - the hardcode is gone, so "prod serves X" is readable again); lot guards: no claim over an individually drafted/listed card, no individual sale/status-change of a live-lot member, mark-sold cascade skips prior sales.
- RELEASE-DRAFT LIFECYCLE (review-round addition): DELETE /api/ebay/draft + card-page "Release draft" button. The eBay offer is deleted or PROVEN already gone (GET 404 = Seller-Hub-deleted draft) before the local listings row goes; a PUBLISHED offer is refused (end it in Seller Hub). This was the reviewer's MAJOR: the new listings guard permanently locked cards whose draft row went stale, with no remedy in the UI.
- HARNESS side (~/harness/nfl-mcp, commit a557f22, service restarted, 21 tools live): ebay_draft_lot refuses members with an individual draft/listing or prior sale; ebay_mark_lot_sold skips members with ANY sale row and reports `skipped`+`note` (the note reaches the Lots page via lib/lotMcp.ts); record_sale and set_status refuse members of a live lot. 54/54 pytest.
- Gates at merge: typecheck clean, 199/199 tests, build ok on merged main (scratch copy - the worktree node_modules is a busy mount, build there always fails; build via git archive into $TMPDIR with a REAL node_modules copy - symlinked or cp -rs node_modules breaks Turbopack's root resolution).
- DEPLOY STATE SETTLED via the Vercel CLI (owner ran `npx vercel login` over SSH into the harness; the token then lives in ~/.local/share/com.vercel.cli/auth.json on this box): production deploys were NEVER lagging - the newest prod build was already 45c3571 READY. The v0.5.3 header was the hardcoded string alone. LESSON: chunk-name overlap between two builds is NOT evidence of source equality (module graphs differ per build environment; the same prod runtime chunk name survives content changes) - verify deploys by the Vercel API (v6/deployments, meta.githubCommitSha) or the CLI, never by chunk comparison.
Open issues / next step: issues #49 (currency representation - OWNER DECISION on EUR/USD for the sales import), #50 (scan UI minors), #51 (docs/ledger lag: lots+sales import have no STORIES section, S18 unticked, scan-algorithm.md Layer 6 drift), #52 (eBay surface minors; fingerprint gate DONE there - mark it). The lot mark-sold cascade guard now lives harness-side; lib/lotDraft.ts create/publish/sold stay dead code on live routes (documented in #51).
Anything Dennis must do: decide the currency question in #49; everything else is filed.

## 2026-12-14 · Hermes GLM-flash · scan-stack audit: the owner's failing leg proven, harness observability closed
Status: Done (harness fix live + verified; app-side tests on this branch)
Branch / PR: ovn/scan-audit (this branch; harness side committed in ~/harness/nfl-mcp).
What changed:
- ENUMERATED: the exact message 'the model did not return a readable answer for that card' reaches the owner from (1) `lib/scanHandler.ts:200` - a harness scan reply card with an error or no candidate (the model path logs these to scan_diag.log; the GEOMETRY path does not), and (2) harness-side `scan_sheet.py` `_cli_scan_band`'s unreadable-answer branch riding a read_pair reply with `candidate: null` - the route answers 200 with the harness's own error and the client surfaces it per row. `lib/cardScan.ts:317` is a DIFFERENT message ('...for that photo') - the anthropic single-card fallback, ruled out.
- PROVEN failing leg: the scan page ALWAYS sends work_dpi (scanDpi default 600), so scanner photos run the geometry flow (scan_sheet geometry -> pair_sheets -> read_pair) which ran NO model read at scan_sheet and wrote NOTHING to scan_diag.log - the owner's 15:31 failures left no trace. Reproduced live with his exact files (`ebay 1.jpeg` + `ebay.jpeg`, work_dpi 600): geometry, 6 cards each, zero diag entries. His 15:31 scans predated the 15:44 pairing-regression merge, whose seam bug (geometry cards turned into error rows) was the message's source; post-deploy the same flow reads correctly end to end (verified live: pair_sheets + 3 read_pairs -> DeMarcus Lawrence / Keldric Faulk / Mason Taylor).
- ROOT evidence for the residual 'degenerate reader' flapping: the CLI transcript of a degenerate attempt (15:41) shows the model DID Read the image - and the image was an UPSIDE-DOWN, misframed corner crop. The degenerate answer is the model honestly failing on garbage input, and the old same-input retry degenerated identically.
- HARNESS fixes (~/harness/nfl-mcp, live since 15:53): `_cli_scan_band` gets a THIRD attempt with the crop rotated 180 degrees in place (the one orientation the aspect guard cannot see; a successful rotated attempt leaves the crop upright in the reply); `read_pair` and the `scan_sheet` geometry branch now write scan_diag.log lines (`mode=read_pair` / `mode=geometry`), verified live. 49/49 pytest.
- APP side: read_pair route-leg tests (the failed back read reaches the client verbatim, never as `unavailable`; 502 names the cause; not-configured keeps the flag; missing crops 400).
Evidence: harness pytest 49/49; `npm test` 119/119, typecheck clean, build ok on this branch. Live: read_pair + geometry diag lines in scan_diag.log after the service restart.
Open issues: the rotation gate (Jev) still mislabels some upside-down crops as upright - the 180-degree third attempt covers the reader, but the crop FRAMING (corner crops) is the geometry rebuild's remaining work (WP7/WP8).
Anything Dennis must do: nothing; merge ovn/scan-audit when ready (bump 0.5.4 rides it).

## 2026-12-14 07:45 · Claude Sonnet 5.5 · C013 scan reliability: whole-batch reader failure
Status: In progress (code and tests done; the running nfl-mcp service NOT restarted, so the fix is not verified live)
Branch / PR: ovn/scan-reliability (commit ef013aa), no PR yet.
What changed:
- `lib/scanHandler.ts`: when every crop in a batch fails in the reader, the reply names the shared cause and the retry count instead of N separate per-card errors (`lib/scanHandler.test.ts`, +1 test).
- Harness side (`~/harness/nfl-mcp/scan_sheet.py`, outside this repo): `run_scan_sheet` returns `batch_failure {crops, cause, retries}` and a "shared cause" note; `scan_diag.log` lines carry `failures= retries= causes=`. Tests in `test_scan_reliability.py`.
Evidence (tests, build, manual checks): `npm test` 115/115 and `npm run typecheck` clean, run on a `git archive HEAD` copy in `$TMPDIR` with the main checkout's `node_modules` linked. In the worktree itself `node_modules` is a busy mount, `npm install` fails (EROFS on `.bin` symlinks) and `papaparse` is missing, so `cardScan`/`entry` tests fail there for environment reasons only. `test_scan_reliability.py` needs `pytest`, which is not installed here, so the Python tests were NOT run. The nfl-mcp endpoint answers on 127.0.0.1:8742 (HTTP 401, auth required), but its process is not visible from this sandbox and there is no systemd user bus, so I could not restart it. `scan_sheet.py` was edited at 07:34 and the service may still hold the old code; `scan_diag.log` last lines show `retries=0 causes=-`, which does not prove the new path ran. `npm run build` not run (known `.vscode` permission problem).
Open issues / next step: restart the nfl-mcp service on the harness, then run one scan with a forced reader failure (or `python -m pytest test_scan_reliability.py`) and check that the reply has `batch_failure` and the diag log shows a non-empty `causes=`. Then open the PR and ship per AGENTS.md.
Anything Dennis must do: restart the nfl-mcp service (or tell me the restart command and grant access to it); install `pytest` for the harness Python tests.
## 2026-12-14 · Claude Sonnet 5.5 · C015 housekeeping (review fixes)
Status: Done
Branch / PR: ovn/housekeeping
What changed:
- Discussion logs: `git status --untracked-files=all discussion` is empty; all 25 files in `discussion/rounds/` are tracked.
- Branches: no local `fix/*`, `story/*` or `revert/*` branches remain. `origin/story/comp-price` is merged into main. `origin/story/merge-policy` is merged too: `git cherry origin/main origin/story/merge-policy` shows its one commit (f28b0c8) as already in main, squashed as 246828e (#2). Remotes kept as the brief says.
- HANDOFF: the round-2/3 entries read "Done (merged to main as 02d5cc8 / c08a986)", branch "deleted", and the stale "apply migration 0006 BEFORE merging" line is marked historical/resolved. They were corrected in place, not only superseded.
- docs/condition-validation.md residual (#36): still OPEN. Verified on 2026-12-13: condition 4000 + CARD_CONDITION descriptor accepted at inventory-item PUT (204) and offer POST (201). NOT verified: LIKE_NEW (2750) with GRADER/GRADE descriptors through publish (publish needs photos). Nothing has been published, so no outcome exists to record. When the first real publish runs, record it in that file; if eBay rejects the descriptors, fix `draft_card._condition_for` per the error.
Evidence (tests, build, manual checks): the earlier 2 failures (lib/cardScan.test.ts, lib/entry.test.ts) were not code bugs: `papaparse` was missing because `node_modules` in this worktree is a read-only mount, so `npm install` fails. In a clean copy (`git archive HEAD` into $TMPDIR, `npm ci`): `npm test` 113 tests, 113 pass, 0 fail; `npm run typecheck` clean; `npm run build` succeeds when the `.env.example` public Supabase vars are set (without them the prerender of /_not-found throws by design in lib/supabase.ts).
Open issues / next step: none for housekeeping; #36 stays open until the first real publish.
Anything Dennis must do: nothing.
## 2026-12-14 · Hermes GLM-flash · Feature B lots (claim C012), finish + review fix round
Status: Code complete and reviewed (ONE owner step left: apply the migration)
Branch / PR: ovn/featB-lots (pushed, NOT merged to main).
What changed:
- The three MCP tools are live on the harness (`ebay_draft_lot`, `ebay_publish_lot`, `ebay_mark_lot_sold` in `~/harness/nfl-mcp/draft_card.py`, registered in `nfl_mcp.py`, committed in the harness repo). nfl-mcp restarted; `tools/list` shows 21 tools with all three lot tools.
- Fixes from the independent GLM-flash review of the changed files (verdict fix; BLOCKER/HIGH all addressed):
  B2 `ebay_draft_from_card` now refuses a card whose lot is draft/listed (the listings trigger never fired on that path). H2 `draft_lot`/`publish_lot` bind the seller via `own_seller` (a named seller must be the caller's own grant). H1 composite FK: `lot_cards (lot_id, user_id) -> lots (id, user_id)` - a member row can never attach to another user's lot. H3 partial unique index `sales (card_id, notes) where notes like 'lot:%'` - a double mark-sold is now a loud failure, not duplicate sale rows. M1 the lot claim re-checks `status = 'in_stock'` (harness and app) so a card that sold between read and claim is not swept in. M2 non-numeric grades no longer crash `uniform_graded_lot` (unparseable grade = not a uniform graded lot) and a member with a grade but no grader is refused. L3 `publish_lot` reports an honest error when the post-publish save fails; L2 trigger also fires on `update of card_id`.
- `ebay_draft_lot` now attaches every member card's stored photos (funnel URLs, the `draft_from_card` pattern) - the single-item lot previously shipped with no images, which eBay refuses to publish.
Evidence: harness `~/collectingcards/.venv/bin/python -m pytest test_nfl_mcp.py test_lots.py test_own_seller.py test_scan_reliability.py` 45/45; app `npm test` 142/142, `npm run typecheck` clean, `npm run build` succeeds.
Deployment invariant (review finding B1, by design): the harness MCP acts as ONE configured user (`NFL_MCP_USER_ID`). The lot routes only behave for the signed-in user whose UUID that is; a mismatch fails safely (the RLS claim verify rolls the lot back with 'one of the cards was put in another lot') - never silently. The route's RLS pre-check stays as the second lock.
Open issues / next step:
- `0011_lots.sql` is NOT applied (no SQL path to project ngxfvhlbrhlqarpwavcf from the harness; the env `SUPABASE_*` keys belong to a different project). Until it is, every lot call fails on missing tables. It is additive and safe to paste as-is; verify `lots`, `lot_cards`, `cards.lot_id`, the trigger, and the nfl_mcp grant afterwards. Publishing a lot on real eBay needs the owner's go.
- Feature A's `ebay_import_sales` (already on harness main) imports `sales_import`, which does not exist in `~/harness/nfl-mcp/` - that tool crashes if called. Not this branch's file; flagged for the Feature A owner.
Anything Dennis must do: paste `supabase/migrations/0011_lots.sql` into the Supabase SQL editor; the first real lot publish needs your go.

## 2026-12-14 · Claude Sonnet 5.5 · Feature B lots (claim C012), reviewer rejection round
Status: Blocked (code done; migration not applied, service not restarted, no browser/DB checks)
Branch / PR: ovn/featB-lots, no PR yet.
What changed:
- MCP tools `ebay_draft_lot`, `ebay_publish_lot`, `ebay_mark_lot_sold` written in `~/harness/nfl-mcp/draft_card.py`, registered in `nfl_mcp.py`, tests in `~/harness/nfl-mcp/test_lots.py` (8 pass with `~/collectingcards/.venv/bin/python -m pytest`). That repo's changes are UNCOMMITTED. Draft rolls back its DB reservation if eBay refuses.
- The app's create/publish/sold routes now call those tools through the harness (`lib/lotMcp.ts`, dollars at the edge) instead of doing the eBay work themselves; each route first checks the lot/cards are visible to the signed-in user. Cancel stays app-side. `lib/lotDraft.ts` is kept (its tests still cover the logic).
- `0011_lots.sql` now also grants the two new tables to the `nfl_mcp` role (the MCP cannot write them otherwise).
Evidence: `node --test lib/lots.test.ts` 29/29 (incl. a new lotMcp test). Full `npm test`, typecheck and build NOT run: this checkout's node_modules is incomplete and a scratch install was denied.
Open issues / next step (BLOCKED):
- Apply `0011_lots.sql` to project ngxfvhlbrhlqarpwavcf: the Supabase tool call was denied in this session. Until it is applied the lot UI and the MCP tools fail on missing tables. Then verify tables, `cards.lot_id`, trigger `listings_refuse_lot_card`, and the nfl_mcp grant.
- Restart the nfl-mcp service (no unit was visible to me) and check `tools/list` shows the three tools and health is ok.
- Run the browser and database checks after that (select 2+ cards, List as a lot, /lots, mark sold; trigger refusal). Not done.
- Noted: `ebay_import_sales` imports `sales_import`, which does not exist in `~/harness/nfl-mcp/`.
Anything Dennis must do: grant the Supabase/migration access (or apply 0011 yourself), restart nfl-mcp, then the live checks; a real lot publish needs your go.

## 2026-12-14 · Claude Sonnet 5.5 · Feature B lots (claim C012), review fixes
Status: In progress (app side built, tested, committed; INCOMPLETE: the MCP tools and the live migration)
Branch / PR: ovn/featB-lots, no PR yet.
What changed:
- Condition rule (review item): eBay's graded condition (2750) needs grader AND grade descriptors, so a lot is graded only when every member has the same grader and the same grade (`isUniformGradedLot` in `lib/lots.ts`). Same grader with different grades is now UNGRADED (4000 + card-condition descriptor), no lone grader descriptor. Aspects follow: `Graded: Yes` plus `Professional Grader`/`Grade` only for a uniform graded lot. New tests check every payload carries either the (27501, 27502) pair or the single 40001 descriptor, and that `item.condition` matches. This is checked against the descriptor rules recorded in `docs/condition-validation.md`, NOT against a live publish (the same residual as singles: LIKE_NEW + grader/grade descriptors has never been publish-tested).
- Earlier in this branch: migration `0011_lots.sql`, `lib/lots.ts`, `lib/lotDraft.ts`, `/api/lots*`, `/lots` page, "List as a lot" on the inventory page, `createDraft` refuses a card in a lot.
Evidence: `npm test` 141/141, `npm run typecheck` clean, `npm run build` succeeds (routes `/lots`, `/api/lots`, `/api/lots/[id]`, `/publish`, `/sold` present). All three ran in a scratch copy with a fresh `npm install`, because this checkout's `node_modules/.bin` is a read-only mount (EROFS); the build needs the two NEXT_PUBLIC_SUPABASE_* values from `.env.example`. The new pages were compiled, never opened in a browser or against a database.
Open issues / next step (NOT done):
- MCP tools `ebay_draft_lot`, `ebay_publish_lot`, `ebay_mark_lot_sold` are NOT implemented. They belong in `~/harness/nfl-mcp/draft_card.py`, outside this checkout and a live service. The app routes do the same job through the user's own eBay token but are not a substitute for the brief's MCP requirement. After writing them, restart the nfl-mcp unit and check health.
- `0011_lots.sql` is NOT applied: this session had no permission to use the Supabase tools. It is additive (2 tables, 1 nullable column, indexes, RLS, 1 trigger). Until it is applied the lot UI and routes fail on missing tables. Verify afterwards: tables `lots`, `lot_cards`, column `cards.lot_id`, trigger `listings_refuse_lot_card`.
- Lot price is sent as USD on EBAY_US like singles; the account sells in EUR (C012 r1 3.6). Feature A's sold-import should recognise `lot-` SKUs via `isLotSku` and call `markLotSold`.
Anything Dennis must do: apply `0011_lots.sql`; have the harness side add the three MCP tools; the first real publish of a lot is the only test of the condition descriptors (publishing needs your go).
## 2026-12-14 · Hermes (GLM 5.3-flash seat) · C011 Feature A: blockers closed, MCP side live-tested, two review rounds passed
Status: Ready to merge ONCE 0012 is applied and the eBay grant belongs to the inventory account (both owner actions, see below).
Done: app suite 119/119 + `tsc --noEmit` clean in this worktree (node_modules symlinked to the main tree; the empty dir was removed first). ebay-mcp suites green (test_ebay_mcp all checks, test_sales_import 12 OK), nfl-mcp suites green (test_nfl_mcp ALL GREEN, test_lots 9 via pytest, test_own_seller now actually RUNS - it was a silent no-op, fixed). Both services restarted with current code and live-verified: `ebay_sold` on 8748 returned the real sold list (40 items, EUR, structured: id/title/SKU/price/date/qty) - 41 before the cancelled-order fix, so the GetOrders cancelled-filter demonstrably drops one phantom sale. Read-only match probe against the real 51 cards x 41 sold items: 6 title matches, 11 review, 24 would-be created, 0 nfl- SKUs on eBay. Independent review (GLM 5.3-flash via OpenRouter, ~$0.02/round): round 1 APPROVE with 2 Medium + 5 Low - all fixed (cancelled sales can no longer be imported via SoldList precedence; the silent 50-page cap is surfaced as `warning`; SSE progress events can no longer break the app's reply parse, regression-tested; match-order comment corrected; RLS mechanism documented honestly) - round 2 APPROVE, residue fixed (dead variable, plain-role runtime guard on both MCP import paths so RLS cannot silently stop applying).
Commits: worktree 467cfbf; ~/ebay-mcp c4db48d; ~/harness 6122cce (only my hunks; the sibling lot work in draft_card.py left uncommitted). Review rounds saved as docs/FEATA_REVIEW_glm.md and docs/FEATA_REVIEW_glm_round2.md.
Blockers (owner/parent actions, not code): (1) apply `supabase/migrations/0012_sales_import.sql` - additive (sales.source/ebay_item_id/ebay_transaction_id + partial unique index); the reviewer's "missing migration" blocker is proven live: 41 real sold items fetch fine and the import dies on the missing columns. No admin DB access exists here (pooler blocks DDL for the nfl_mcp role, dashboard not signed in), the parent's Supabase MCP applies it. (2) The eBay grant (5465gmbh) is stored under auth user 7d20458d... while the inventory (51 cards) and the service's NFL_MCP_USER_ID belong to 1d3ac023... - own_seller correctly refuses, so the sync returns "this user has no eBay connection" until the owner reconnects eBay while signed in as the inventory account (or repoints NFL_MCP_USER_ID; env values untouched here per the rule).
Anything Dennis must do: apply 0012, reconnect eBay from the inventory account, then a Preview run on the Sales page compared to Seller Hub; the merge itself is the parent's.

## 2026-12-14 · Claude (Sonnet 5.5) · C011 Feature A: reviewer rejection follow-up
Status: Blocked (migration 0012 not applied, services not restarted, no live preview)
Done: full suite 118/118 and `tsc --noEmit` clean, run in a writable copy of HEAD (this worktree's node_modules is read-only and incomplete, which is why two tests failed to load here: papaparse missing). Harness changes committed: ~/ebay-mcp 661c779, ~/harness 159bab7 (only my files; unrelated dirty files left alone).
Not done, and why: Supabase MCP calls are denied in this session, so 0012 is NOT applied and the sync still fails on every call until it is. No systemd user bus here, so ebay-mcp (8748) and nfl-mcp (8744) are NOT restarted; both answer but run the old code until restarted. No live dry-run, so GetOrders parsing, counts and date range are unverified; the 60-day SoldList / ~90-day GetOrders limit is from API docs, not a probe. The two independent review rounds and the end-to-end check were not run.
Anything Dennis must do: apply 0012 (additive); `systemctl --user restart ebay-mcp nfl-mcp` and health-check; run Preview on the Sales page and compare to Seller Hub; then the review rounds and merge.

## 2026-12-14 · Claude (Sonnet 5.5) · C011 Feature A: eBay sales import (review fixes)
Status: In progress (code fixed and tested; NOT shippable until 0012 is applied and the services restarted)
Branch / PR: ovn/featA-sales-import (no PR yet)
What changed: supabase/migrations/0012_sales_import.sql (additive); lib/salesSync.ts (+test), POST /api/ebay/sales-sync, Sales page sync action, card detail. Harness side (outside repo): ~/ebay-mcp/sales_import.py, ebay_mcp.py, ~/harness/nfl-mcp/draft_card.py.
Review fixes: (1) seller binding: the route reads the caller's own ebay_tokens.ebay_username (RLS) and sends it as `seller`; the harness (draft_card.own_seller, and ebay_mcp.import_sales for the standalone service) resolves the seller from the authenticated user's own grant and refuses any other seller or a user with no grant. It no longer falls back to "alphabetically first grant". (2) Full checks run in a writable copy ($TMPDIR, since this worktree's node_modules is read-only): npm test 118/118, tsc --noEmit clean. Python: nfl-mcp 29 pass (incl. new test_own_seller.py), ebay-mcp 14 pass.
Backfill: eBay's Trading SoldList is capped at 60 days by the API itself, and GetOrders/Fulfillment reach ~90 days; nothing older is exposed by any API this token can call. So "everything eBay still has" via API = SoldList now. Older sales need an eBay Seller Hub CSV export (Reports > Downloads, Orders), which is not built; the UI says the window is 60 days. Needs Dennis's decision whether to build the CSV import as its own story.
Evidence NOT obtained: migration 0012 not applied (Supabase MCP calls were denied here); services not restarted (no systemd bus in the sandbox); the live SoldList response was not probed (the eBay trading_api tool was denied), so the parser is validated against the documented shape only.
Open issues / next step: apply 0012, restart ebay-mcp and nfl-mcp (user units), then run "Preview eBay sales" on the Sales page, check the parsed counts against Seller Hub, then sync and merge. Note C012 plans 0011; 0012 chosen to avoid the clash.
Anything Dennis must do: apply 0012; restart the two services and health-check them; decide on the CSV backfill.

## 2026-12-05 · Claude Sonnet 5.5 · fix round 3 (Fable review #2)
Status: Done (merged to main as c08a986; later builds ran on Vercel)
Branch / PR: fix/round3, merged in c08a986; the local branch is deleted.
What changed:
- #3 `/auth/reset` is exempt from the AuthGate redirect, the Loading screen and the nav bar (`isPublicPath` in `lib/authHash.ts`). Login and reset pages read the Supabase error hash (`authHashError`) and say "The link expired or was already used - request a new one."
- #4 `loadAllCards` orders by `created_at` then `id`. #5 `.order("id")` on the entry route's cache read and the scan page's cache read.
- #8 reset page calls `signOut({scope:"others"})` after `updateUser` (best effort). #9 magic link uses `shouldCreateUser:false` and the neutral "If that address has an account..." message.
- #7 `handleSheet`: only reason `unavailable` sets `unavailable:true` (503); timeout/failed return 502 "The splitter failed - try again or scan the cards one by one."
- #12 `cliCall` kills the process group on every failure and retries only non-timeout failures (a timeout is one attempt).
- #14 SalesBox refuses a second sale, checks the status update error and deletes the just-inserted sale on failure. #15 sales page pages `.range` + `.order("id")`.
- #19 account-deletion route answers 503 when `failed` is non-empty; failed public-key lookups are cached per kid for 10 min (max 500 kids). #21 `dollarsToCents` strings must match `^\d+(\.\d{1,2})?$` after stripping `$`, commas, spaces; `value_source` capped at 200.
Evidence (tests, build, manual checks): `npm test` 106 pass, `npm run typecheck` clean. New tests: authHash, handleScan splitter failure, cliCall timeout not retried, dollarsToCents strict cases, valueSource cap. `npm run build` fails in this sandbox before and after my changes (Turbopack gets "Permission denied" reading `.vscode`, a masked device node; webpack fails on `/home/dennis/package.json`), so the build is unverified here. Not tested: the auth hash handling in a browser, SalesBox, sales paging, deletion route (no component/route harness).
Open issues / next step: none; the fixes are in main (the build ran on Vercel). Migrations untouched (0008 runs separately).
Anything Dennis must do: in the Supabase dashboard enable "secure password change" (review #8).

## 2026-12-04 · Claude Sonnet 5.5 · fix round 2 (Fable full-repo review)
Status: Done (merged to main as 02d5cc8; migration 0006 is in the repo)
Branch / PR: fix/round2, merged in 02d5cc8; the local branch is deleted.
What changed:
- #1 sheet grid: the scan page has a 1-4 rows x 1-4 columns selector (default 3x2) shown in sheet mode; rows/cols travel in the request (JSON or multipart), `gridDim()` validates whole numbers 1..4 (else 400), and `splitSheet` always passes `--rows/--cols` to split_sheet.py.
- #2 size_ok/refined: `split_sheet.py` already printed both per record (no Python change); `splitSheet` now reads `size_ok` into each crop. The handler does not scan a crop with neither `size_ok` nor `refined`: it comes back as `{error: "no card found", no_card: true}`. Zero usable cards is now a 200 `{sheet: true, cards: [...], note: "No cards were found..."}` (was a 503 fallback to single-card), so the page shows it. The 12-card cap now counts only scanned crops.
- #3 CLI scope: `--allowedTools "Read(//tmp/nflscan-*/**)"` (built from `os.tmpdir()`), `--disallowedTools Bash,Edit,Write,...`, `--strict-mcp-config`; the hint is gone from the CLI prompt.
- #4 CLI hang: `defaultExec` uses `killSignal: SIGKILL` + a detached child and reports its pid (`onSpawn`); `cliCall` races exec against a timer (timeout + 5 s) that kills the process group (`-pid`).
- #5 eBay: grader xor grade -> `DraftError("no_grade")`; a graded card with an unknown grader or a non-numeric/non-step grade is refused too (no half-specified condition). `createDraft` checks it before any eBay call; the route maps `no_grade` to 422.
- #6 `record_sale` refuses a card already `sold` ("this card is already recorded as sold").
- #7 entry/scan: migration `0006_checklist_cache_year_brand_key.sql` adds generated columns `card_key`, `year`, `brand` to `checklist_cache` (computed from card_no / set_label, so the harness filling the cache changes nothing). `cardFromResolution` carries year/brand (cache column, else `parseSetLabel`) and ORs in the scan's rookie/auto/patch flags (the scan page sends them with the choice; the route ignores non-booleans). Scan resolution with no parallel read and >1 version of that number returns `review` with a "Parallel unconfirmed" note (mass entry keeps "no hint = base"). Both prefilters (scan page, /api/entry) query `card_key` with `cardKey()`.
- #8 `update_card` / `add_card`: a new or changed estimate/comp inserts a `card_values` row (source = optional `value_source`, default `mcp`), best-effort (a failed insert never fails the card write). Both fields changed = two rows with the same source (the table has no field column).
Evidence: `npm test` 102/102 (new tests for each fix, incl. a never-settling fake exec for the race timer); `npm run typecheck` clean; `detached` + `killSignal` checked at runtime with a real `sleep`. `npm run build` fails here only on `.vscode` permission denied (as in earlier entries).
Open issues / next step: (historical, resolved: the fixes are in main) apply migration 0006 BEFORE merging (the scan page and /api/entry now filter on `card_key`; without the column they error). It is additive (generated columns, no UPDATE) but untested against a real Postgres: the regexes (lookahead, `\s`) are standard but check the `year`/`brand`/`card_key` values on a few rows after applying. Run `npm run build` where `.vscode` is readable. A live CLI scan with the scoped tools is still untried: confirm the CLI honours `Read(//tmp/...)` path syntax on this harness (the tmpdir there must be /tmp, else the pattern follows `os.tmpdir()`).
Anything Dennis must do: nothing new; the migration above is the one step before merge.

## 2026-12-03 · Claude Sonnet 5.5 · S15c wiring: sheet photo -> N candidates in the review queue
Status: In progress (code, tests, typecheck done; `next build` could NOT run here; never run on a real sheet; uncommitted on s15c-wiring, no PR)
Branch / PR: s15c-wiring, no PR yet.
What changed:
- `split_sheet.py`: `--refine` (each size_ok band goes through `refine_card.refine`; on a hit the crop is the warped card and the record gets `refined:true` + `quad` in sheet px, else the plain band, `refined:false`) and `--max-edge N` (written crops downsized; records stay in original px). `refine_card` is imported lazily (it imports this module's constants).
- `lib/sheetSplit.ts`: temp file, `.venv/bin/python split_sheet.py ... -o <tmp>/crops --refine --max-edge 1600`, 90 s timeout, temp dir removed in `finally`, returns `[{buffer, bbox, long_px, refined}]`. No venv: system `python3` is used only if `import cv2, numpy` works, else `unavailable` ("scanned as a single card"). Timeout / crash / bad JSON are separate plain-word failures.
- `lib/scanHandler.ts` / `app/api/scan/route.ts`: `sheet: true` (JSON, or multipart field `sheet`; optional `scan_scale`). Auth and the rate limit run first, so a sheet counts as 1 request. Crops are scanned through the unchanged `scanCard`, 3 at a time; at most 12 (`skipped` + `note` otherwise); a failing crop becomes an `error` card, not a failed sheet. Reply `{sheet:true, cards:[{index, bbox, image_b64, result | error}], skipped, note?}`. Unavailable / no crops -> 503 `{error, unavailable:true}`. `maxDuration` 60 -> 300. The handler still has no db handle beyond `auth.getUser`.
- `app/scan/page.tsx`: "Sheet (multiple cards)" checkbox. In sheet mode the ORIGINAL file is uploaded (not shrunk: the size guards assume scan resolution, ~2100-2700 px card long side) and the placeholder is replaced by one item per card ("Card N · file"), using the existing Row UI unchanged. On `unavailable` the page shows the plain-word note and scans the file as a single card.
Evidence: `npm test` 85/85 (11 new in `lib/sheetSplit.test.ts`: mocked exec for argv/JSON/crops/cleanup, venv-missing both ways, timeout/crash/garbage; handler: 3-crop sheet -> 3 candidates, auth first, 12 cap, partial failure, unavailable, sheet:false unchanged, multipart flag). Python `unittest test_split` 15/15 (new CLI --refine test). `npm run typecheck` clean. `npm run build` fails here only on `.vscode` permission denied (as in earlier entries).
Open issues / next step: tests use `node --test` like the rest of the repo (not vitest). The client does not downscale in sheet mode, so a phone photo of a sheet has the wrong pixel scale for the guards (bands get widened / size_ok false, refine skipped): pass `scan_scale` or use flatbed scans until a real-sheet check. The crop images ride back in the JSON (<=12 x ~0.3 MB). `unavailable` also covers "no cards found". Run `npm run build` where `.vscode` is readable; one live sheet on the harness.
Anything Dennis must do: a real sheet scan to try it; the harness needs `tools/cropsheet/.venv` (README).

## 2026-12-03 · Claude Sonnet 5.5 · S15c stage-A crop service (sheet split + card refine)
Status: In progress (code and synthetic tests done; not wired in; never run on a real scan; no PR)
Branch / PR: s15c-crop-cascade, no PR yet.
What changed: new `tools/cropsheet/` (Python, own git-ignored `.venv`: opencv-python-headless 5.1, numpy 2.5). `split_sheet.py` is stage A, a clean-room port of stages 1-2 of `docs/reference/scan-pipeline-findings.md`: loose mask, projection gaps, deepest gap within +/-22%, N derived from gap structure, per-column row bands for staggered sheets, 4% leeway or `--pad`, physical size guard (widen under 1900 px, `size_ok` flag, no refine when outside). `refine_card.py` is stage B (neonbinder geometry, credited): LAB 0.5/1.0 and Canny candidates, merge, hull, minAreaRect, 4-line fit with the 12 degree fallback, frame-filling demotion, size guard, `warp_card` snapped to 2.5:3.5. Classical only. README states stages 3 (orientation) and 4 (pairing) are out of scope. `.gitignore` gets `tools/cropsheet/.venv`.
Evidence: `cd tools/cropsheet && .venv/bin/python -m unittest test_split -v`: 14/14 (2x3 grid, staggered 3+2, right item spanning two rows, single card, deepest-gap-beats-nearest-dip, widening, size-guard unit, blank sheet, tilted-card corners, size-guard-on-refine, frame-filling demotion, bitten corner). Manual: CLI on a rendered 2x3 sheet, and a full-resolution (5468x5892, work scale 0.41) sheet split in 0.3 s into six size_ok bands. `npm test` / typecheck not rerun (no JS changed).
Open issues / next step: wire into the app (next round) with a Python call from the harness, not Vercel. Needs a run on real scans: thresholds are from the doc but untested on real paper, and the mask assumes paper brighter than the holders. Refine on a pale card in a faint holder can land on the printed border (~7 px inside) in synthetic tests. Two holders with no seam are not split. Order is column-major, not reading order.
Anything Dennis must do: provide a few real scan sheets (incl. sheet 8 and 22 style) for a threshold check.

## 2026-12-03 · Claude Sonnet 5.5 · S15 cli provider added - zero-cost scanning on the subscription seat
Status: In progress (code, tests, typecheck done; `next build` could NOT run here; nothing live-tested; no PR)
Branch / PR: s15-cli-provider, no PR yet.
What changed:
- `lib/cardScan.ts`: `SCAN_PROVIDER=cli` adapter (`cliCall`). Spawns `claude -p <prompt> --model <m> --allowedTools Read --output-format json` via `execFile` (no shell), 120 s timeout, cwd = a per-call temp dir. The image is written to `os.tmpdir()/nflscan-*/card.<ext>`, the prompt says "Read the image <path> and ...", and the dir is removed in `finally`. The env drops `ANTHROPIC_API_KEY` and sets `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`. The envelope's `result` is unwrapped and de-fenced, then goes through the shared parse + one-firm-retry. Exec failure (timeout, non-zero exit, `is_error`, bad envelope) retries once, then a plain-word 502.
- Model from `SCAN_MODEL_CLI` (default `claude-haiku-5-5`); binary from `SCAN_CLI_BIN` (default `/home/dennis/.hermes/tools/node-26.7.0-linux-x64/bin/claude`). No API key needed for this provider. `scanCard` takes an injectable `exec` (the tests mock it instead of spawning).
- `.env.example`: all three providers with trade-offs. `app/api/scan/route.ts` and `lib/scanHandler.ts` unchanged: the provider abstraction held, the temp-file handoff stays inside the adapter.
Evidence: `npm test` 74/74 (new: argv, temp path in prompt and removed after, no API key in env, SCAN_MODEL_CLI / SCAN_CLI_BIN, envelope + fences + error envelope, parse retry, timeout -> retry -> success and -> plain error). `npm run typecheck` clean. `npm run build` fails here only on `.vscode` permission denied (as in earlier entries).
Open issues / next step: run `npm run build` where `.vscode` is readable; one live call with a real photo on the harness (not done: the CLI was not run). Anyone who can set the scan hint can steer a CLI that has the Read tool (hint is capped at 300 chars and sign-in is required). The in-memory rate limit does not bound CLI concurrency. cli is harness-only: do not set it on Vercel.
Anything Dennis must do: on the harness set `SCAN_PROVIDER=cli` (and optionally `SCAN_MODEL_CLI`); the `claude` binary must be logged in via OAuth.

## 2026-12-02 · Claude Sonnet 5.5 · checker round 1 fixes
Status: In progress (code, tests, typecheck done; `next build` could NOT run here; nothing committed)
Branch / PR: fix/checker-round-1, uncommitted worktree for review.
What changed:
- eBay account deletion (`app/api/ebay/account-deletion/route.ts`, `lib/ebayDeletion.ts`): erase moved to `eraseEbayData(db, target)`; every delete result is checked, failures are collected, and the route answers 200 `{erased, failed}` (after the erase, no longer in `after()`). A missing `SUPABASE_SECRET_KEY` / URL logs a clear error and reports it in `failed`. A malformed JSON body after a valid signature returns 200, not 500.
- OAuth callback: if the identity lookup returns neither user id nor username, the connect fails (`?ebay=identity_failed`) and no token is stored.
- OAuth replay: `start` sets httpOnly, SameSite=Lax, 15-min cookie `ebay_oauth_nonce` (Path `/api/ebay/auth`, Secure in production) with a random nonce also inside the encrypted state; `callback` returns 401 in plain words unless the cookie equals the state nonce, and clears the cookie on every outcome.
- `lib/ebayDraft.ts`: before POSTing an offer, GET `/offer?sku=`; an UNPUBLISHED/DRAFT offer is adopted (404 = none). A save_failed retry therefore reuses the offer.
- Scan: `handleScan` checks sign-in first (401, body untouched), then 20 scans/min per user in memory (429), then reads the body via a callback. New `scanRequest(req, db)` holds the whole route logic; `app/api/scan/route.ts` only builds the client.
- Test honesty: the circular spy is replaced by a mocked Supabase client injected into `scanRequest` whose every access other than `auth.getUser` is recorded; the test asserts none, and that an unauthenticated request's body was never consumed. Added tests for the 429 window, state nonce, offer adoption and erase success/failure.
Evidence: `npm test` 69/69, `npm run typecheck` clean. `npm run build` fails here only on `.vscode` permission denied (same as the S11/S15 entries).
Open issues / next step: run `npm run build` where `.vscode`/`.idea` are readable. The UI does not yet show the `?ebay=` result (`identity_failed` included), so the plain-word message for a failed connect is not displayed anywhere yet (app/cards UI was out of scope). The in-memory scan limit is per server instance.
Anything Dennis must do: confirm `SUPABASE_SECRET_KEY` is set in Vercel (the deletion route needs it).

## 2026-12-02 · Claude Sonnet 5.5 · S15 Scan photos to add cards (core)
Status: In progress (code, tests, typecheck done; `next build` could NOT run here; committed on the branch, no PR, not merged, nothing live-tested)
Branch / PR: story/s15-scan, no PR yet.
What changed:
- `lib/cardScan.ts`: provider-agnostic vision client. `SCAN_PROVIDER` anthropic (default, `claude-haiku-5-5`, `output_config.effort: low`) or openrouter (`z-ai/glm-5.3-flash`); models via `SCAN_MODEL_ANTHROPIC` / `SCAN_MODEL_OPENROUTER`; keys `ANTHROPIC_API_KEY` / `OPENROUTER_API_KEY`. Strict-JSON prompt (null when unreadable, never invent digits), shared parse + one firmer-reminder retry, 429/5xx backoff x2 (500 ms, 1 s), 5 MB image cap, plain-word errors. Prompt discipline credited to neonbinder-app in the header.
- `lib/scanHandler.ts` + `app/api/scan/route.ts`: POST JSON `{image_b64, media_type, hint?}` or multipart `file`; requires a signed-in Bearer token (the call costs money); returns `{candidate, provider, model}`; no database write.
- `lib/scanReview.ts` + `app/scan/page.tsx` ("Scan cards" in the nav, `components/AuthGate.tsx`): drop/paste/pick, canvas downscale (1600 px, JPEG, under 4 MB base64), per-photo editable form, live checklist match against `checklist_cache` (S17 `resolveRow`, several set-name spellings), variant picker when ambiguous, "Looks right" per card, confirm per card, "Confirm N reviewed" only takes ones ticked. Matched/picked cards save via the existing `/api/entry` `choices` path; cards not on the checklist are inserted as free text with `unverified = true` (the entry endpoint would drop the scanned player name). Editing a field clears "Looks right".
- `.env.example` documents the SCAN_* variables.
Evidence: `npm test` 65/65 (new lib/cardScan.test.ts: parse clean/fenced/malformed, retry on both adapters, backoff, 5 MB/media rejection, both adapters with mocked fetch, handler 401 and zero data-table calls via a spy client, source scan for write calls, review resolution). `npm run typecheck` clean. `npm run build` fails here exactly as in the S11 entry: `.vscode` / `.idea` are character devices (Permission denied in Turbopack's CSS scan; `--webpack` fails resolving /home/dennis/package.json). Needs a run where those are gone.
Open issues / next step: run `npm run build` elsewhere, then PR and merge per AGENTS.md. Not verified live: the Anthropic `output_config.effort` field on `claude-haiku-5-5` and the OpenRouter model id (one real call each with a throwaway photo). The page itself was not exercised in a browser. Vercel's ~4.5 MB request body limit is why the client targets under 4 MB. One call per photo (front only; backs and S15b scanner client are not built). Scan route has no rate limit beyond sign-in.
Anything Dennis must do: set `SCAN_PROVIDER` (optional) and `ANTHROPIC_API_KEY` (or `OPENROUTER_API_KEY`) in Vercel.

## 2026-11-30 · Claude Sonnet 5.5 · S11 Create an eBay draft in one click (no-ePID default path)
Status: In progress (code, tests and typecheck done; `next build` NOT run; nothing committed, no PR; migration 0005 not applied)
Branch / PR: story/s11-ebay-draft, uncommitted.
What changed:
- `POST /api/ebay/draft {card_id}` (app/api/ebay/draft/route.ts, lib/ebayDraft.ts): runs as the signed-in user (Bearer = Supabase access token, RLS, no service key). Refreshes the stored eBay token, `PUT inventory_item/{sku}` + `POST offer` (EBAY_US, FIXED_PRICE, qty 1, category 261328, price = list price else estimate), saves a `listings` row (`draft`, offer id, title, price). **Never calls publishOffer.** A card that already has a draft listing returns it instead of creating a second one. 429/5xx retry twice (500 ms, 1 s); eBay errors are returned in plain words; missing token -> 409 `not_connected` ("Connect your eBay account first").
- OAuth: `GET /api/ebay/auth/start` (needs the Bearer header, so the page fetches it and navigates to the returned `{url}`) and `GET /api/ebay/auth/callback`. The callback has no session, so the user's Supabase token travels in the AES-GCM-encrypted, 15-minute `state`; the refresh token is stored AES-256-GCM encrypted (`EBAY_TOKEN_ENCRYPTION_KEY`) in the new `ebay_tokens` table (migration `0005_ebay_tokens.sql`, RLS own rows, additive). Return path is restricted to same-site paths.
- `/api/ebay/account-deletion` (lib/ebayDeletion.ts): GET challenge (sha256 of code + `EBAY_VERIFICATION_TOKEN` + endpoint URL; `EBAY_DELETION_ENDPOINT` overrides the derived URL), POST verifies `x-ebay-signature` against eBay's Notification API public key (cached 1 h), answers 200, then deletes the matching `ebay_tokens` row and that user's eBay `listings`. That erase has no user session, so it uses `SUPABASE_SECRET_KEY` (server-only; same variable S16 uses). Cards are kept.
- Card page: "Create eBay draft" button with done / connect-eBay / error states (links to https://www.ebay.com/sh/lst/drafts).
- `.env.example` documents all EBAY_* variables (`EBAY_ENV=sandbox` switches endpoints; optional business-policy ids and `EBAY_MERCHANT_LOCATION_KEY` are included in the offer when all set).
Evidence: `npm test` 53/53 pass (incl. lib/ebayDraft.test.ts: payload, condition mapping, no-token state, retry/backoff, listings write, crypto, state, challenge). `npm run typecheck` clean. `npm run build` could not run: the checkout has unreadable `.vscode` / `.idea` entries (character devices, not mine) and Turbopack's CSS scan dies with "Permission denied" on `.vscode`. Re-run where those are gone.
Deviations / uncertainties:
- **Condition ids differ from the brief**: I used eBay's trading-card system as I remember it, graded = 2750 (`LIKE_NEW`) with grader/grade condition descriptors (27501 / 27502), ungraded = 4000 (`USED_VERY_GOOD`) with card-condition descriptor 40001 = "Near Mint or Better". The brief's 4000/5000 fallback looked wrong for the modern system. The grader/grade descriptor value ids (PSA 275010 ... grade 10 = 275020, 9.5 = 275021 ...) are from memory and **unverified against a live call**: check them in the sandbox (lib/ebayDraft.ts `CONDITION`, `GRADER_IDS`, `GRADE_STEPS`). Unknown graders still get the "Professional Grader" / "Grade" item specifics.
- "Availability DRAFT" does not exist in the Inventory API: an offer that is never published (status UNPUBLISHED) is the draft. Whether it shows under Seller Hub > Drafts, and whether eBay accepts an offer without business policies, is untested; the offer carries the policy ids only when the env vars are set.
- The signature check (ECDSA, digest from the key response, DER signature) is written to eBay's docs but untested against a real notification.
Open issues / next step: apply 0005 (additive), run `npm run build`, commit, PR, merge per AGENTS.md; test the whole flow in the sandbox once the RuName exists; S11's MCP tool `create_ebay_draft` is not part of this change.
Anything Dennis must do: register the redirect URL and put its RuName in `EBAY_RUNAME`; set `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_TOKEN_ENCRYPTION_KEY` (long random), `EBAY_VERIFICATION_TOKEN` (32-80 chars), `SUPABASE_SECRET_KEY` in Vercel; then enter the account-deletion endpoint URL (`https://nflinventory-weld.vercel.app/api/ebay/account-deletion`) + token in the eBay portal and turn the exemption off. Create seller business policies and a location if you want the drafts publishable later.

## 2026-11-28 17:30 · Claude Sonnet 5.5 · S7 MCP endpoint
Status: In progress (code written and unit-tested; NOT committed, typechecked or built; OAuth sign-in not enabled)
Branch / PR: story/s7-mcp-endpoint, no commit and no PR. The sandbox mounted `.git`, `node_modules`, `package.json` and `package-lock.json` read-only, so I could not commit, install or run `tsc` / `next build`.
What changed (all uncommitted in the worktree):
- `lib/mcpTools.ts`: the 7 spec tools (`search_cards`, `get_card`, `add_card`, `update_card`, `set_status`, `record_sale`, `inventory_summary`), argument validation, dollars to cents.
- `lib/mcpServer.ts`: a small hand-written JSON-RPC handler (initialize, ping, tools/list, tools/call), because the official `@modelcontextprotocol/sdk` could not be installed here. Swapping it in later is contained to `app/api/mcp/route.ts` and `lib/mcpServer.ts`.
- `app/api/mcp/route.ts`: POST only; Bearer must be a Supabase access token; 401 + `WWW-Authenticate` with resource_metadata otherwise. `app/.well-known/oauth-protected-resource/route.ts`: metadata naming Supabase Auth.
- `lib/mcpTools.test.ts`: 20 tests with a stub client (every tool, validation, cents conversion, rollback on a failed sale).
- `docs/MCP.md`.
Deviations from the task brief, deliberately: the brief offered an INGEST_TOKEN or service key plus OWNER_USER_ID. A service key bypasses RLS, and STORIES.md S7 says never use it for tool calls, so tools run under the caller's own Supabase token and INGEST_TOKEN / OWNER_USER_ID are left for S16. Tool names follow the S7 contract table, not the brief's list_cards / get_profit.
Evidence: `node --test lib/*.test.ts` 29/29 pass. `npm run typecheck` and `next build` NOT run (no node_modules).
Open issues / next step: `npm install` (adds `@modelcontextprotocol/sdk` only if wanted), run typecheck and build, fix anything they flag, commit, PR, merge per AGENTS.md. Acceptance items still open: Supabase OAuth server + consent page, claude.ai end-to-end test, two-account isolation test.
Anything Dennis must do: enable Supabase Auth → OAuth Server (dynamic client registration) and set a consent URL; needed before claude.ai can sign in.

## 2026-11-28 · Claude Sonnet 5.5 · S17 Quick mass entry
Status: In progress (code, tests and typecheck done; `next build` NOT run here; nothing committed, no PR; migration not applied)
Branch / PR: story/s17-mass-entry (worktree .worktrees/s17-grid), uncommitted.
What changed:
- `/entry` page (app/entry/page.tsx, "Quick entry" in the nav): keyboard grid Set / Card # / Parallel hint. Enter and arrows move down/up, Tab moves right, Enter on the last row adds one. Pasting text containing a tab or newline into any cell is parsed as TSV/CSV (header line dropped) and fills rows from that cell down.
- `POST /api/entry` (app/api/entry/route.ts): runs as the signed-in user (access token forwarded, so RLS applies). Resolves rows against `checklist_cache`: exact → card created with platform identity; ambiguous → returned as a review list, NOT created; no match → created as free text with `unverified = true`. A second call `{choices}` creates the cards for review picks (variant re-read from the cache server-side). Max 500 rows.
- Summary line (created / matched / in review / unverified), unverified list with reasons, and per-set checklist dates (stale-cache visibility).
- lib/entry.ts + lib/entry.test.ts: paste parsing and resolution (set and card-number normalisation, base card for an empty hint, exact then word-subset hint match).
- supabase/migrations/0003_checklist_cache.sql: `checklist_cache` (RLS, own rows) and `cards.unverified boolean default false`. Additive only. NOT applied to the database.
Evidence: `npm test` 19 pass (incl. 3 new); `npm run typecheck` clean. `npm run build` could not run: `npm install` fails in this worktree with EROFS (read-only symlink creation in node_modules/.bin), so next is not installed here.
Open issues / next step:
- Apply 0003 (additive), then run `npm install && npm run build` where installs work; open PR.
- TODO (harness): populate `checklist_cache` per set from the football MCP checklist tool (rows: set_key = lowercase letters+digits of the set name, set_label, card_no, player_names, team, subset, parallel, serial_to, flags, checklist_date). The app cannot reach the MCP from Vercel, so the spec's lazy fetch-on-first-use and the per-set refresh button are not built; until a set is cached its rows land as unverified. Cache rows are per user (user_id), so the harness must write them as Dennis's user (or the policy needs a shared variant if an S16 ingest token is used).
- Review picks are per row, not once per group of identical hints.
Anything Dennis must do: decide how the harness authenticates when writing checklist_cache (user token vs. the S16 ingest token).

## 2026-11-28 18:10 · Claude Sonnet 5.5 · S9 Value history + price-research screen
Status: In progress (code written; tests + typecheck pass; `next build` NOT verified; migration not applied; no PR)
Branch / PR: story/s9-research-screen, no PR yet.
What changed:
- supabase/migrations/0004_card_values.sql (additive): `card_values` (card_id, value_cents, source, observed_at, user_id) and `ebay_comps_cache` (one row per card: query, comps jsonb, fetched_at), both with RLS (owner-only policies). NOT applied to the project yet.
- components/ValueHistory.tsx: history list (date, source label, value) plus "Record value" (price + source, default `manual`). Each record inserts a card_values row and sets `cards.estimate_cents`. Shown in the card page sidebar and on the research page.
- app/cards/[id]/research/page.tsx: value history + manual entry, and a separate "eBay comps · last 3 asking prices" section (football MCP value stays the primary number, per C010).
- app/api/cards/[id]/comps/route.ts: cache-first proxy using the caller's own Supabase token (RLS applies, no service key). Fresh cache (<24 h, same query) is returned without querying; otherwise it calls `ebay_search` at `CC_MCP_URL` if that env var is set; otherwise (Vercel) it returns the cache with status "unavailable".
- lib/values.ts + lib/values.test.ts: source labels, manual-value check, history sort, cache freshness, comps normalisation (max 3), query builder.
Evidence: `npm test` 22/22 pass. `tsc --noEmit` exit 0. `next build` failed in this worktree only because Tailwind's scanner hit unreadable harness dotfiles (.bash_profile, permission denied); a clean-tree build was not run (the attempt was denied), so build is unverified.
Open issues / next step:
- Run `next build` from a clean checkout; apply 0004 to the project; then open the PR.
- Routes: the app uses `/cards/[id]` (plural), so the new page is `/cards/[id]/research`, not `/card/[id]/…`. The history view is a component on the card page rather than its own route.
- The MCP call in the route (`tools/call` with `{query, limit: 3}`, no session handshake, reply parsed as JSON or one SSE frame) is untested against the real cc-mcp; adjust to its real `ebay_search` contract. Nothing populates `ebay_comps_cache` on Vercel until the harness (or a reachable CC_MCP_URL) provides results.
- Not done: S9's inventory hover (source + date of the current value) and MCP-side history rows (S7/S8 must write card_values too).
- `npm install` needed `--no-bin-links` here (read-only symlinks); package-lock.json is untouched.
Anything Dennis must do: set `CC_MCP_URL` (and `CC_MCP_TOKEN` if needed) in Vercel only if the MCP becomes reachable; otherwise comps are supplied from the harness side.

## 2026-11-24 · Claude Sonnet 5.5 · C002 + C003 import data-loss fixes
Status: In progress (code done and built clean; PR not opened; count query untested live)
Branch / PR: story/C002-C003-import-data-loss, no PR yet. The page edit was swept into the harness's commit 4b4f9e3 on main; lib/importResult.ts and its test are committed on the branch (1830936).
What changed:
- C002: `undo()` in app/import/page.tsx now counts sales and listings on the batch's cards first (embedded `cards!inner` count). Sales present: undo is refused with "N sales recorded on cards from this import - delete those sales first". Only listings: the confirm names them ("M listings will be deleted too"). The card-delete error is checked; the import_batches row is only deleted if the card delete succeeded; errors are shown.
- C003: the importer collects each sale insert's outcome; `summarizeSaleInserts` / `saleWarning` (new lib/importResult.ts) produce an amber banner "N of M sold rows lost their sale: <first message>" with an Undo link, shown even when zero sales landed. The loop keeps going.
- No migration. The Postgres-RPC variant is deferred.
Evidence: in a clean clone of the branch (so the stray .vscode in the working dir is absent): `npm test` passes, `npm run typecheck` clean, `next build` succeeds (7 routes). The count query is `select("id, cards!inner(import_batch_id)", {count:"exact", head:true}).eq("cards.import_batch_id", id)`; supabase-js emits `?select=id,cards!inner(import_batch_id)&cards.import_batch_id=eq.<id>` (checked with a stub fetch), the standard PostgREST inner-join filter, and sales/listings each have exactly one FK to cards. NOT run against live Supabase (no throwaway user available: sign-ups are off and there is no service key), so the filtering itself is unverified.
Open issues / next step: open a PR; before merging, check the undo count on a real batch with sales (expect >0 refusal) and on a batch without (expect 0). Untracked .vscode/.idea/.bashrc etc. in the working dir are not from this change.
Anything Dennis must do: nothing.

## 2026-11-24 · Claude (with Dennis) · Stories and claims as issues on the board
Status: Done
Branch / PR: docs/board-issues
What changed: Dennis wants one surface that he, Claude sessions and the harness can all read and edit. Every story (S1–S17 → issues #8–#24, label `story`) and claim (C001–C010 → #25–#34, label `claim`) is now an issue carrying the full story/claim text and a link to its source. Done stories (S1–S5) and settled claims (C002, C003, C006, C007, C010) are closed. Board 5: the bare draft cards are gone; open issues sit in Next (S7), Building (S11, S12) or Triaged; closed ones plus the triaged requests #3–#6 are in Done. AGENTS.md "The project board" rewritten: who syncs issue ↔ STORIES.md, who moves and closes what.
Evidence (tests, build, manual checks): board checked in the browser; 17 open + 14 closed items, columns as listed.
Open issues / next step: Kind, Priority, Points still empty on the board (harness). STORIES.md "Feature-request intake" section should mention the story/claim issues (operator's file; not edited here).
Anything Dennis must do (keys, settings, decisions): none.

## 2026-11-24 · Claude (with Dennis) · Project board for visibility
Status: Done
Branch / PR: docs/project-board
What changed: Created GitHub Project "nflinventory" (https://github.com/users/2weiX/projects/5): columns Inbox → Triaged → Next → Building → Done; fields Kind, Story, Priority, Points, Source; auto-add of repo issues and PRs. Added one draft card per story (S1–S17) and claim (C001–C010) in its current column. AGENTS.md now has "The project board" section: who moves which card.
Evidence (tests, build, manual checks): board checked in the browser: 26 cards, statuses match STORIES.md and claim frontmatter as of today.
Open issues / next step: Kind, Priority and Points are still empty on the cards; the harness operator should fill them at the next triage. Keep cards in step with stories and claims.
Anything Dennis must do (keys, settings, decisions): none.

## 2026-11-23 · Claude (with Dennis) · Agents ship their own work
Status: Done
Branch / PR: story/merge-policy
What changed: PR #1 (Price field) merged and live. AGENTS.md has a new "Shipping" section: agents merge their own PR once Done, wait for the Vercel deploy, smoke-check /login, and revert on failure. Additive migrations allowed; destructive ones wait for Dennis.
Evidence (tests, build, manual checks): Vercel status `success` on a10b841.
Open issues / next step: S7 MCP endpoint.
Anything Dennis must do (keys, settings, decisions): Nothing. Destructive DB changes will show up here when an agent needs one.

## 2026-11-23 · Claude (with Dennis) · Deploy + "Price" (last eBay comp) field
Status: Done
Branch / PR: story/comp-price (merged to main)
What changed:
- App is live at https://nflinventory-weld.vercel.app. Added NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in Vercel (all environments). Supabase Site URL + redirect set to the Vercel domain. Dennis created his account; public sign-ups are now OFF.
- New column `cards.comp_cents` (migration 0002, applied) = **Price**, the last researched eBay comp. `estimate_cents` = **Est. price** (used when there's no comp). `list_price_cents` = eBay list price (ask), no longer shown in the inventory list.
- Importer: a sheet column "PRICE" now maps to Price (comp), not list price. "list price"/"ask" still map to list price.
- Inventory list shows Price and Est. price; sorting and the total use Price, falling back to Est. price.
- Data fix (Dennis asked): the Midnight import had put PRICE into list price; moved those 35 values to comp_cents. 50 cards, every one has Price or Est. price.
Evidence (tests, build, manual checks): npm test 9/9, typecheck clean, next build ok, SQL count check after the move.
Open issues / next step: S7 MCP endpoint is still the top story. S8 (value refresh) should write comp_cents.
Anything Dennis must do (keys, settings, decisions): Supabase org shows "Exceeding usage limits" (likely another project); check before it restricts this one.

## 2026-11-23 · Claude (with Dennis) · eBay keyset compliance
Status: Done (account setting), follow-up added to S11
Branch / PR: main (docs only)
What changed: eBay Production keyset `nflinventory` was "Non Compliant". Dennis enabled the Marketplace Account Deletion **exemption** (reason: "I do not persist eBay data"); the keyset now shows as compliant. Added an S11 acceptance criterion: build the account-deletion endpoint and switch off the exemption before the app stores any eBay data.
Evidence: eBay developer portal, Alerts & Notifications (production) no longer shows "Non Compliant"; "Get OAuth Application Token" is now offered.
Open issues / next step: S11 still needs the eBay user sign-in setup (RuName with accept/decline URLs on the Vercel domain) and the keys in Vercel env vars.
Anything Dennis must do: deploy to Vercel so the RuName and the account-deletion endpoint have a real address.

## 2026-11-21 · Claude (setup session) · v1 baseline
Status: Done (S1–S5, S6 CSV part)
Branch / PR: main @ initial commit
What changed: Schema `0001_init.sql` (cards, sales, listings, import_batches, card_profit view, row-level security). Next.js app: inventory, card page, sales & profit, import wizard (.xlsx / .csv / Google Sheets link), CSV export.
Evidence: `npm test` 9/9 pass (incl. real rows from both sheets); full sheets parse 82/82 and 73/73; `next build` clean; two-user row-level security test in a rolled-back transaction (user B sees 0 rows, profit maths correct).
Open issues / next step:
- Screens not yet seen in a browser (no deployment at the time). First agent: once the Vercel preview exists, do a visual pass at desktop and 375 px.
- Next story: **S7 MCP endpoint** (P0), then S9 → S8 → S10 → S16 (Whatnot board pricing).
Anything Dennis must do:
- Deploy on Vercel with the two env vars from `.env.example`; set Supabase Auth Site URL to the Vercel URL; create your account; then turn off "Allow new users to sign up".
- Import toppsinventory from the live Google Sheet (it carries the eBay IDs), then inceptioninventory.
- For S16: on the harness, add a step that pushes priced boards to `/api/ingest/boards` and polls `/api/ingest/requests` (contract in `docs/INGEST.md` once S16 is built). Generate a long random `INGEST_TOKEN` and set it in Vercel and on the harness; also set `SUPABASE_SECRET_KEY` and `OWNER_USER_ID` in Vercel.
- When eBay approves the developer account: create the Production keyset + RuName and put them in Vercel env vars (unblocks S11).
