# Handoff log

Newest entry first. Every agent adds one entry at the end of its turn (format in `AGENTS.md`).

## 2026-12-14 14:00 · Claude Sonnet 5.5 · C014 review-rejection follow-up 2
Status: In progress. Still NOT done: migration 0013 not applied, no PR merged, no issue closed.
Branch / PR: ovn/open-issues (no PR).
What changed:
- #44: refresh failures are split: `TokenError.permanent` (invalid_grant/invalid_scope/unauthorized_client on a 4xx) says "reconnect"; a timeout or eBay 5xx now says "temporarily unavailable" (503) and no longer sends the user through consent. The token call has a 20 s timeout. `/api/ebay/status` returns `expires_in_days`; the eBay page warns under 30 days and no longer mislabels the expiry as "since". Marketplace/currency/category v1 limits documented in ebayDraft.ts.
- #46: concurrent `createDraft` for one card is single-flighted (test: one POST, one row); a fired ebayFetch timeout is tested; refresh-failure wording tests; Python subprocess fixtures (blank sheet, EXIF-rotated, missing file). Fixed a real failure: the corpus CLI test only worked from tools/cropsheet (relative script path).
Evidence: `npm test` 175 pass/0 fail; `tsc --noEmit` clean; `npm run test:db` rls.sql PASSED + 240 parity; `python -m unittest test_split` (venv) 13 OK, and discover from the repo root OK.
Not done and why:
- Migration 0013: the Supabase connector refused permission again (list_migrations denied), so it is neither applied nor verified. I did not look for another route to the database.
- GitHub: no `gh` and no token in this session; unauthenticated API is read-only. No PR, merge or issue close, so the claim's falsifier is not met.
- #38 caller + refresh button: the football MCP output shape and Dennis's token exist only on the harness. #42 needs Dennis's cowork scan-6 summary. #44 server-side OAuth nonce row: a flow redesign I can't test without eBay. #46 scan save/duplicate path still untested.
Anything Dennis must do: grant the Supabase connector (or apply 0013 yourself) and verify with `select table_name, column_default from information_schema.columns where table_schema='public' and column_name='user_id'`; open/merge the PR and close #37 #40 #44 #45 with a token; paste the #42 text; decide #38's caller and the OAuth nonce table.

## 2026-12-14 11:00 · Claude Sonnet 5.5 · C014 review-rejection follow-up
Status: In progress. The C014 batch is NOT complete: no PR merged, no issue closed or API-verified, migration 0013 NOT applied.
Branch / PR: ovn/open-issues (no PR).
What changed:
- #44 OAuth: `lib/ebayAuth.ts` derives per-purpose keys with HKDF ("token" at rest, "state" in the OAuth round trip). `decrypt` still falls back to the old SHA-256 key for stored refresh tokens, so live rows keep working. The state blob no longer opens as a token blob and vice versa.
- #44 account deletion: a failed erase (including a missing SUPABASE_SECRET_KEY) now also POSTs a text alert to `DELETION_ALERT_WEBHOOK` when that env var is set. The route still answers 503 so eBay retries.
- Tests: key-purpose separation and legacy-token decrypt (ebayDraft.test.ts); a signed deletion notice whose erase fails answers 503 and fires the webhook (routes.test.ts, real ECDSA key).
Evidence: `npm test` 172 pass, 0 fail; `node node_modules/typescript/bin/tsc --noEmit` clean.
Still open, and why:
- Migration 0013: the Supabase connector was denied in this session, so I could not apply or verify it. AGENTS.md allows an agent to apply it (it only changes column defaults, so it is additive). Apply it with the Supabase MCP or SQL editor, then check: `select table_name, column_default from information_schema.columns where table_schema='public' and column_name='user_id'`.
- GitHub: there is no `gh` and no token here, so I can't open or merge a PR, close issues, or verify them through the API. The claim's falsifier (named issues closed, fixes merged, verified by API) is therefore not met.
- #38: the harness-side caller (reads the football MCP `checklist` tool, calls `fill_checklist` with Dennis's token) and the app's refresh button are not built. The football output shape and the token are only on the harness.
- #42: the reference workflow needs Dennis's cowork scan-6 summary text.
- #46 not done: concurrent createDraft, ebayFetch timeout firing, scan save/duplicate path, subprocess test with EXIF/blank fixtures.
- #44 not done: moving the Supabase JWT out of the OAuth state into a server-side nonce row. Today the state is AES-GCM encrypted (eBay logs see ciphertext) and bound to the browser by the nonce cookie. A nonce table is a schema change and needs Dennis's decision.
- #48 scoped out explicitly: #10 (lives in the harness MCP, outside this repo), #17 (composite FKs only matter once sign-ups open; they are off), #18 (PKCE changes a browser auth flow I cannot test here). #2, #11 (file only), #22, #23, #24, #25 are done as in the 09:30 entry.
Anything Dennis must do: apply 0013; give a session a GitHub token (or run the merge and issue closes yourself); paste the #42 text; decide #38's caller and the OAuth nonce table.

## 2026-12-14 09:30 · Claude Sonnet 5.5 · C014/C015 open-issue batch + housekeeping (review round 2)
Status: In progress. Code, tests and clean-checkout build are green; NOT merged and NO issue closed, because this sandbox has no `gh` and no GitHub token (the REST API answers unauthenticated reads only).
Branch / PR: ovn/open-issues (pushed, no PR). It merges cleanly into main. The sibling branches (scan-reliability, featA, featB) conflict with it in docs/HANDOFF.md and a few lines of scanHandler.ts / lib/types.ts / lib/ebayDraft.ts: whoever merges second resolves those.
What changed (scope = discussion/claims/C014 claim.md: #43 #45 #46 #48 #40 #38 #37 #42, plus #36 #44 from the brief):
- Review fix: the MCP body cap counts BYTES (`readTextCapped` streams and cancels at the cap; a chunked multi-byte body under 256K characters is refused). Only a single `scan_card` call may exceed 256 KB (up to 8 MB, a photo); everything else is 413 above 256 KB.
- #38: new MCP tool `fill_checklist` (harness fills checklist_cache as Dennis's user through his own token, so no policy change: RLS stays `own rows`). Inserts first, then drops the set's older rows, so a failed call never empties the cache. NOT built: the harness-side caller that reads the football MCP, and the app's refresh button.
- #42: new read-only MCP tool `scan_card` (image_base64, media_type, hint) wrapping lib/cardScan.ts; saves nothing. NOT done: capturing the owner's cowork summary as the reference workflow (needs Dennis's text).
- #43: split_sheet.py rejects images under 4 px cleanly (exit 2) and sets OPENCV_IO_MAX_IMAGE_PIXELS before cv2 loads; `bands()` lost its unused length arg; refine_card.py deleted earlier. sheetSplit.ts pairs crops by card_NN number (a missing file no longer shifts bboxes), warns when CROPSHEET_PYTHON is set but missing, caches the cv2 probe. scanHandler.ts refuses a multipart upload over 40 MB on Content-Length / file.size before buffering. cardScan.ts: no retry for ENOENT/EACCES/logged-out CLI; DEFAULT_CLI_BIN is now bare `claude` (SET `SCAN_CLI_BIN` where the CLI is not on PATH, the old default was a /home/dennis path); stale nflscan-*/nflsheet-* temp dirs are swept once per process. app/scan: per-card in-flight guard on Confirm, the parent's stale checklist match is cleared as soon as a field is edited, and a 429 from the scan limit waits and retries (up to 4x 15 s) instead of failing the rest of a big drop. (rotate-to-portrait already runs on the refined crop; no change needed.)
- #44, #45, #40, #36, #37: as in the 07:55 entry below (published-offer guard, dead-draft cleanup, Origin check, batch limit -32600, rate limit, update_card grade rule, card_profit tie-break, YTD in INVENTORY_TZ, title/DB-filter tests, value history from the card form).
- #46: `lib/routes.test.ts` calls the real handlers (mcp, account-deletion GET/POST, draft, OAuth callback incl. nonce mismatch / expired / declined / identity_failed, entry, comps) with Request objects and a faked fetch; `lib/alias-hooks.mjs` makes the `@/` alias resolve under `node --test`. `lib/gaps.test.ts`: verifySignature against a real generated ECDSA key (good, tampered, wrong key, unknown kid), grader-only/unknown-grader/bad-grade conditions, record_sale twice. `npm run test:py` and `npm run test:db` wire the Python and database tests in. The corpus test now uses the interpreter running it (it hard-coded a missing tools/cropsheet/.venv, which was the Python "error"). NOT done: concurrent createDraft, ebayFetch timeout firing, scan save/duplicate path, subprocess test with EXIF/blank/tiny fixtures (tiny is covered).
- #48: #2 `supabase/tests/rls.sql` now RUNS (`npm run test:db`, PGlite, no live DB) and fails when RLS is disabled; #11 migration `0013_user_id_claim_defaults.sql` (defaults on the 8 user_id columns; NOT applied to the live project); #22 value history from the card form; #23 SQL/JS parity: the test found a real mismatch (JS `\s` strips no-break spaces, Postgres does not; Postgres strips U+0085, JS does not) and `cardKey` now follows Postgres; #24 "Mark verified" button on the card page clears `unverified`; #25 done earlier. NOT done: #10 (lives in the harness MCP, outside this repo: use set_config(..., true) and reject set_config statements), #17 composite FKs (only matters once sign-ups open; sign-ups are off), #18 PKCE (a browser flow change I could not test here).
- Housekeeping (C015): see the 07:55 entry; rounds logs are tracked on main, merged local branches deleted.
Evidence: clean checkout of the commit (`git archive` + `npm ci --ignore-scripts`): `next build` succeeds, `npm test` 170 pass, `npm run test:db` rls.sql PASSED + 240 parity combinations agree, `tsc --noEmit` clean. `~/collectingcards/.venv/bin/python -m unittest test_split` 10/10 (system python3 lacks numpy; use the venv). In the working tree `next build` fails only because the sandbox mounts device nodes at ./scripts, ./.vscode, ./.idea (untracked, not in git).
Open issues / next step: someone with a GitHub token opens the PR, merges it (squash), then closes #37 #40 #44 #45 and comments the NOT-done lists above on #36 #38 #42 #43 #46 #48; verify through the API. After merge apply 0013 (additive default change) and spot-check Postgres whitespace: `select count(*) from checklist_cache where card_no ~ '[^\x01-\x7e]'`.
Anything Dennis must do: set `SCAN_CLI_BIN` on any host that uses SCAN_PROVIDER=cli without `claude` on PATH; paste the cowork scan-6 summary for #42; decide #38's caller (harness script calling fill_checklist with his token); decide #18.

## 2026-12-14 07:55 (earlier entry, same batch) · Claude Sonnet 5.5 · C014/C015 open-issue batch + housekeeping (partial)
Status: In progress (code done and tested; issues NOT closed, see below)
Branch / PR: ovn/open-issues, no PR yet.
What changed:
- #44 `createDraft`: probes the SKU's offers BEFORE the inventory-item PUT and refuses a PUBLISHED one (`already_published`, 409); the probe now has the shared retry; a stored draft is verified with GET /offer/{id} and a 404 drops the dead row and makes a fresh draft (any other failure keeps it); every eBay call has a 20 s timeout.
- #36 condition mapping: comment now cites docs/condition-validation.md; test pins the verified values. The publish-time residual (graded 2750 descriptors) stays open until the first real publish.
- #45 MCP route: Origin check (`MCP_ALLOWED_ORIGINS` extra), 256 KB body cap, batches over 20 rejected with -32600 (no silent truncation), per-user rate limit (120/min, in memory), `update_card` enforces grade-needs-grader, `card_profit` paging ties broken by card_id, YTD year taken in `INVENTORY_TZ` (default Europe/Berlin). New `lib/mcpGuard.ts`. (Cents strictness was already fixed in round 3.)
- #37/#48(#22) the card form writes card_values rows for a changed estimate/comp (`valueChanges`).
- #48(#25) entry route no longer returns raw DB messages; comps `?refresh=1` throttled to once a minute per card. #48(#2) `supabase/tests/rls.sql` (rolled-back two-user isolation test).
- #43 deleted dead `tools/cropsheet/refine_card.py` (README updated). #40 title-truncation tests (`lib/format.test.ts`) and the MCP Origin check.
- C015: HANDOFF round-2/3 entries marked Done/merged; local merged branch story/C002-C003-import-data-loss deleted (fix/round2, fix/round3 were already gone; remotes kept). The discussion/rounds logs are already tracked on main.
Evidence (tests, build, manual checks): `npm test` 128 pass, `tsc --noEmit` clean (node_modules installed with --no-bin-links; `next build` not run). rls.sql was NOT run: it would touch the live database.
Open issues / next step: not done: #38 (needs the checklist_cache policy decision), #42 (scan_card MCP tool, blocked on S7 live), #46 route tests (routes use the `@/` alias, no harness), #43 scanHandler/cardScan items (left to the scan-reliability branch to avoid conflicts), #48 #10/#11/#17/#23/#24/#18. No GitHub issue was closed: this sandbox has no `gh` and no token.
Anything Dennis must do: run supabase/tests/rls.sql on a branch DB; close the issues that are done (#44 mostly, #45) once merged.

## 2026-12-05 · Claude Sonnet 5.5 · fix round 3 (Fable review #2)
Status: Done (merged to main as c08a986 "merge fix/round3"; the local branch is deleted)
Branch / PR: fix/round3, merged into main.
What changed:
- #3 `/auth/reset` is exempt from the AuthGate redirect, the Loading screen and the nav bar (`isPublicPath` in `lib/authHash.ts`). Login and reset pages read the Supabase error hash (`authHashError`) and say "The link expired or was already used - request a new one."
- #4 `loadAllCards` orders by `created_at` then `id`. #5 `.order("id")` on the entry route's cache read and the scan page's cache read.
- #8 reset page calls `signOut({scope:"others"})` after `updateUser` (best effort). #9 magic link uses `shouldCreateUser:false` and the neutral "If that address has an account..." message.
- #7 `handleSheet`: only reason `unavailable` sets `unavailable:true` (503); timeout/failed return 502 "The splitter failed - try again or scan the cards one by one."
- #12 `cliCall` kills the process group on every failure and retries only non-timeout failures (a timeout is one attempt).
- #14 SalesBox refuses a second sale, checks the status update error and deletes the just-inserted sale on failure. #15 sales page pages `.range` + `.order("id")`.
- #19 account-deletion route answers 503 when `failed` is non-empty; failed public-key lookups are cached per kid for 10 min (max 500 kids). #21 `dollarsToCents` strings must match `^\d+(\.\d{1,2})?$` after stripping `$`, commas, spaces; `value_source` capped at 200.
Evidence (tests, build, manual checks): `npm test` 106 pass, `npm run typecheck` clean. New tests: authHash, handleScan splitter failure, cliCall timeout not retried, dollarsToCents strict cases, valueSource cap. `npm run build` fails in this sandbox before and after my changes (Turbopack gets "Permission denied" reading `.vscode`, a masked device node; webpack fails on `/home/dennis/package.json`), so the build is unverified here. Not tested: the auth hash handling in a browser, SalesBox, sales paging, deletion route (no component/route harness).
Open issues / next step: none; shipped (merge c08a986). Migrations untouched (0008 ran separately).
Anything Dennis must do: in the Supabase dashboard enable "secure password change" (review #8).

## 2026-12-04 · Claude Sonnet 5.5 · fix round 2 (Fable full-repo review)
Status: Done (fixes are in main; migration 0006 is in supabase/migrations; the local branch is deleted)
Branch / PR: fix/round2, merged into main.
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
Open issues / next step (historical, shipped in merge 02d5cc8): apply migration 0006 BEFORE merging (the scan page and /api/entry now filter on `card_key`; without the column they error). It is additive (generated columns, no UPDATE) but untested against a real Postgres: the regexes (lookahead, `\s`) are standard but check the `year`/`brand`/`card_key` values on a few rows after applying. Run `npm run build` where `.vscode` is readable. A live CLI scan with the scoped tools is still untried: confirm the CLI honours `Read(//tmp/...)` path syntax on this harness (the tmpdir there must be /tmp, else the pattern follows `os.tmpdir()`).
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
