---
claim: C014-open-issue-batch-audit-residue-43-45-46-
round: 1
role: researcher
model: z-ai/glm-5.3-flash
harness: hermes (Ultron on Dennis's Linux harness)
date: 2026-12-14
---

# R1 research: state of the open-issue batch (#43 #45 #46 #48 #40 #38 #37 #42)

Method, all gathered 2026-12-14 08:35-08:55 CET (UTC+1), read-only:
1. The GitHub tracker 2weiX/nflinventory through the REST API with the harness's
   stored credential. I read the 8 named issues, their comments, and the full
   pull-request list. API timestamps below are UTC.
2. The repo at main f18e30a and the wave branch `ovn/open-issues` at 28e8472
   (worktree `~/worktrees/ovn-open-issues`), plus the harness's own
   `~/harness/nfl-mcp` tree.
3. Four first-hand runs by me (the researcher) on a `git archive` copy of the
   branch: the npm test suite, tsc, the PGlite database test, the Python suite,
   and a clean-checkout `next build`.

Every figure carries date, population, sample size and source. Interest flags:
no source here has a commercial interest in the answer. The one self-report I
relied on (the builder's HANDOFF entries on the branch) I treated as a claim,
not evidence: every load-bearing number in it I re-derived myself. One anomaly
in that self-report is recorded in section 5. Per the discussion-loop rules I
did not touch or read the live Supabase database (gap G1).

## 1. What the claim needs

The claim batches eight tracker issues: audit residue #43 #45 #46 #48 #40 and
functional gaps #38 #37 #42. Its falsifier: if after the wave the named issues
remain open on GitHub (verified by the API), while fixes are merged and tests
added per each issue's own description, the batch is not done. So the batch is
done only when every named issue is closed, with merged fixes and the tests
each issue asks for. Section 2 is the API state. Sections 3-4 check the two
conditions (merge, tests) issue by issue.

## 2. GitHub state: all eight issues still open, no PR for the batch

| # | Issue | State | Updated (UTC) | Labels |
|---|---|---|---|---|
| 37 | card edit form and MCP writes write no card_values rows | open | 2026-12-02 12:01 | finding |
| 38 | checklist_cache: lazy fetch, refresh, no population path | open | 2026-12-02 12:01 | finding |
| 40 | title truncation + DB-filter tests; MCP Origin check | open | 2026-12-02 12:01 | finding |
| 42 | S15d: MCP scan_card tool + cowork vision workflow | open | 2026-12-03 11:26 | story, P1 |
| 43 | scan pipeline minors (python, rotation, tmp sweep, save-guard) | open | 2026-12-04 18:08 | finding |
| 45 | MCP endpoint minors (batch limit, cents, paging ties) | open | 2026-12-04 18:08 | finding |
| 46 | test gaps: no route tests, no python-CI wiring, no subprocess | open | 2026-12-04 18:08 | finding |
| 48 | review-2 residue: RLS test, FK scoping, GUC hardening, parity | open | 2026-12-05 12:40 | finding |

Population = the 8 named issues; sample = all 8; source = REST
`/repos/2weiX/nflinventory/issues/{n}`, fetched 2026-12-14 08:4x CET.

2.1 All 8 issues are open. None has a closing reference. (API, 2026-12-14 08:4x CET)
2.2 The repo holds 4 pull requests in total, all closed and merged on
    2026-11-23/24 (docs and early stories). No PR exists for the open-issue
    batch. (REST `/pulls?state=all`, 4 results, 2026-12-14 08:4x CET)
2.3 Exactly one issue has a comment: #42, from 2weiX on 2026-12-03 11:26 UTC,
    "Reference landed (835a01e): docs/reference/scan-pipeline-findings.md".
    Commit 835a01e (2026-12-03 12:26 +0100) is on main and on every wave
    branch, and the file exists in the branch worktree (5778 bytes). So the
    cowork summary the issue asks for is on record. (API comment + `git log`,
    read 2026-12-14)

## 3. The wave branch: built and tested, not merged

| # | Fact | Population / sample | Source |
|---|---|---|---|
| 3.1 | Branch `ovn/open-issues` holds 6 commits, 2026-12-14 07:42-08:14 +0100: b68cab8 (07:42, the main batch), b2fa59b (07:52), e7b868c (07:53, HANDOFF), c43481a (07:54), 9a4a31b (08:04, follow-ups), 28e8472 (08:14). Diffstat vs main: 44 files changed, 1839 lines added and 379 lines removed. | the branch, all commits | `git log --pretty='%h %ad %s' main..ovn/open-issues`, `git diff main...ovn/open-issues --stat`, run 2026-12-14 08:4x CET |
| 3.2 | The branch is NOT merged: `git branch -r --contains 28e8472` lists only `origin/ovn/open-issues`; main is at f18e30a. The live app on Vercel runs main, so none of the batch is deployed. | main + the branch | git, run 2026-12-14 08:4x CET |
| 3.3 | I re-ran the suite myself in the branch worktree: npm test = 175 pass, 0 fail, ~1.2 s. tsc --noEmit clean. | lib/*.test.ts full suite, 1 run | my run 2026-12-14 08:5x CET |
| 3.4 | I re-ran the database test myself: `npm run test:db` (PGlite, local, no live DB) applies migrations 0008, 0009, 0010, 0013 locally; rls.sql PASSED; parity 240 combinations agree. | 1 run | my run 2026-12-14 08:5x CET |
| 3.5 | I re-ran the Python suite myself: `~/collectingcards/.venv/bin/python -m unittest discover -s tools/cropsheet` = 13 tests, OK, 6.7 s. | 13 tests, 1 run | my run 2026-12-14 08:5x CET |
| 3.6 | Clean-checkout build: `git archive HEAD` into a fresh dir + node_modules hardlinked from the worktree. Without env vars the build FAILS at lib/supabase.ts:7 ("Set NEXT_PUBLIC_SUPABASE_URL...", the known C005 behavior). With the three NEXT_PUBLIC_* values from .env.example it BUILDS (BUILD_ID 7wp-pPjz6CycTy-f_mLBl). So #46's "verify build on a clean checkout" holds, but only with env present - the C005 cold-start gap is separate and still open. | 1 archive copy, 2 build attempts | my run 2026-12-14 08:5x CET |
| 3.7 | Merge hygiene: `git merge-tree --write-tree` reports 0 conflicts between ovn/open-issues and main, ovn/scan-reliability, ovn/featA-sales-import, ovn/featB-lots, ovn/housekeeping. The HANDOFF's warning about sibling-branch conflicts no longer matches the trees I measured. | 5 merge simulations | my run 2026-12-14 08:5x CET |

## 4. Issue-by-issue: what the branch delivers against each issue's own text

| Issue | Asked for | On the branch (evidence) | Verdict |
|---|---|---|---|
| #37 | card_values insert alongside every estimate/list-price write, "S8's set_values where this matters most" | lib/values.ts:71 `valueChanges`; app/cards/[id]/page.tsx:66-67 inserts card_values rows on estimate/comp change; lib/mcpTools.ts `recordValues` (best-effort) wired into add_card/update_card; test values.test.ts. No `set_values` tool exists in the app's MCP tool list (tools: search_cards, get_card, add_card, update_card, set_status, record_sale, inventory_summary, fill_checklist, scan_card), so the "S8's set_values" path named in the issue has nothing to attach to here. | Partially done: card form + MCP writes covered; the set_values path named in the issue is absent from this repo's MCP surface |
| #38 | decide the caller: harness fills via the S16 ingest token, or RLS policy change + cron; lazy per-set fetch and refresh button from the spec | lib/mcpTools.ts:427 new tool `fill_checklist` (inserts, then drops the set's older rows; validates at :235). NOT on the branch: no harness-side caller (zero occurrences of fill_checklist in ~/harness/nfl-mcp, grep 2026-12-14) and no refresh button (no "refresh" in app/entry/page.tsx). The decision the issue demands is still Dennis's. | Half done: the tool exists, the caller and the button do not, and the decision is unmade |
| #40 | (1) 80-char title truncation tests (2) comps/entry DB-filter tests (3) Origin check on /api/mcp; audience validation if Supabase supports resource indicators | (1) lib/format.test.ts:11,19. (2) lib/mcpTools.test.ts:65,77 (search_cards applies and neutralises filters). (3) app/api/mcp/route.ts:32 `originAllowed` + MCP_ALLOWED_ORIGINS; route.ts:15 advertises the oauth-protected-resource metadata. Audience validation: the metadata document exists; I found no resource-indicator binding in the token check and do not know whether Supabase supports it - unverified either way. | Done as asked, except the audience-validation clause which is unverified |
| #42 | S15d: scan_card MCP tool + cowork-vision workflow; capture the cowork summary as the reference workflow | lib/mcpTools.ts:455 read-only `scan_card` (image_base64, media_type, hint; saves nothing). The reference doc landed 2026-12-03 on main (835a01e, docs/reference/scan-pipeline-findings.md, see 2.3). The S7 MCP endpoint code is on main; the tool goes live only when the branch merges and deploys. The story issue itself stays open until then. | Built on the branch; live only after merge+deploy; the reference capture the issue wanted is done (2.3) |
| #43 | ~12 scan-pipeline minors | split_sheet.py: OPENCV_IO_MAX_IMAGE_PIXELS=120M at :29, clean "image too small (under 4px)" + exit 2 at :195, MIN_EDGE_PX=4 at :37; refine_card.py DELETED (issue asked: delete or wire in); sheetSplit.ts:127 pairs crops by card_NN number, :113 warns when CROPSHEET_PYTHON is set but missing; scanHandler.ts:236-237,414-417 size cap before arrayBuffer (40 MB); cardScan.ts:266 no retry on ENOENT/EACCES/EPERM, :56 SCAN_CLI_BIN replaces the hard-coded /home/dennis path, :272-298 stale-tmp sweep once per process; app/scan/page.tsx:601-614 in-flight guard on save, 429 wait-and-retry at :175 (4x15s). "rotate-to-portrait on the refined aspect": the HANDOFF says already correct; I did not independently re-verify this one item. | Done on the branch (one cosmetic item taken on the builder's word) |
| #45 | batch over 20 must be rejected with JSON-RPC code -32600, no silent truncation; rate limit and body cap; strict cents; grade-needs-grader on update_card; card_profit tie-break; YTD in owner's timezone | app/api/mcp/route.ts:28 (code "-32600"), :56-57 (empty and oversized batches reject with it); lib/mcpGuard.ts: MAX_BATCH=20, MAX_BODY_BYTES=256K streamed (readTextCapped :57), rate limit 120/min in memory (:8-9,28); dollarsToCents strict `/^\d+(\.\d{1,2})?$/` - identical on main, this was fixed in the 2026-12-05 round-3 merge, not new here; update_card grade rule lib/mcpTools.ts:318; card_profit `.order("sold_at").order("card_id")` :420; yearInZone INVENTORY_TZ (default Europe/Berlin) :483-484. | Done on the branch (cents item was already on main) |
| #46 | route tests, python-CI wiring, subprocess integration, fixtures, ECDSA vector, build on clean checkout | lib/routes.test.ts (325 lines): real handlers for mcp, account-deletion GET/POST, draft, OAuth callback (nonce mismatch, expired, declined, identity_failed), entry, comps; lib/alias-hooks.mjs makes `@/` resolve under node --test. lib/gaps.test.ts (92 lines): verifySignature against a real generated ECDSA key (good, tampered, wrong key, unknown kid), grader-only/unknown-grader/bad-grade, record_sale twice. package.json:11-12 wires test:py + test:db into npm. tools/cropsheet/test_split.py: blank sheet (:169), EXIF-rotated (:181), missing file (:202), and a real-subprocess CLI test (:137, :160-162). Clean-checkout build: I ran it myself, it passes with env (3.6). Still missing per the issue's own list: the scan save/duplicate-path test (lib/scanHandler.test.ts has no such case) and verifySignature against eBay's REAL key (tests use a generated key). | Mostly done; two named items explicitly still missing |
| #48 | #2 RLS test; #10 GUC transaction-local; #11 user_id defaults; #17 composite FKs; #22 history from card page; #23 0006/entry parity; #24 unverified clear; #25 raw 500s + comps throttle; #18 PKCE | #2 supabase/tests/rls.sql (80 lines, rolled-back two-user isolation) + run-local.mjs; PASSED in my run (3.4). #11 migration 0013_user_id_claim_defaults.sql EXISTS on the branch; applied only to the local PGlite copy, not to the live project (G1). #22 = the #37 card-form path. #23: the test found a real mismatch (JS \\s strips no-break spaces, Postgres does not; Postgres strips U+0085, JS does not) and cardKey now follows Postgres (lib/entry.ts:42, test lib/entry.test.ts:78). #24 "Mark verified" button, app/cards/[id]/page.tsx:83-115. #25: entry route catches and answers a generic 500 (route.ts, catch at :92); comps refresh throttled to 1/card/minute (comps/route.ts:55-57). NOT done: #10 - I checked the harness itself: nfl_mcp.py:794-795 still sets the GUCs with is_local=false and there is no set_config rejection anywhere in ~/harness/nfl-mcp; #17 and #18 are scoped out in the HANDOFF (sign-ups off; browser flow untestable here) but the issues' own text does not release them. | 5 of 8 items done on the branch; #10 confirmed open on the harness; #11 file-only; #17/#18 untouched |

## 5. Findings that reshape the claim

5.1 The falsifier's two halves point at different actors. The code half (fixes
    built, tests added) is in good shape on the branch - my own runs confirm
    175 npm tests, 13 Python tests, the RLS test, and a clean-checkout build.
    The GitHub half is untouched: no PR, no merge, no issue closed, no API
    verification. The batch cannot be done today no matter how good the branch
    is, because nothing on GitHub has moved (2.1-2.2).
5.2 The blocking resource is a GitHub token. The builder's three HANDOFF
    entries all say the sandbox had no `gh` and no token. This harness session
    DOES reach the API through the stored git credential (I used it for every
    call in section 2). So the PR-open/merge/close step can run from the
    harness, or Dennis can run it by hand.
5.3 Anomaly in the builder's self-report: its HANDOFF entries are timestamped
    09:30, 11:00 and 14:00 on 2026-12-14, but the branch's last commit is
    08:14 and the wall clock here read 08:52 CET when I checked. The git
    record contradicts the HANDOFF times. I therefore dated nothing from the
    HANDOFF; commit times and my own runs are the timestamps in this round.
    The content of the entries matched the code everywhere I checked.
5.4 Two tracker issues this claim names are not fully coverable inside this
    repo: #48's #10 lives in ~/harness/nfl-mcp (I confirmed it is still open
    there), and #38's decision plus #42's cowork summary are owner inputs.
    #42's input arrived on 2026-12-03 (2.3); #38's has not.
5.5 #46's clean-checkout build passes only when NEXT_PUBLIC_* env vars are
    present (3.6). That is the C005 gap, not a batch regression, but the
    batch's "build on a clean checkout" item should be read with that caveat.

## 6. Explicit gaps (checked, not found; I stopped looking at each)

G1. Whether migration 0013 is applied to the live Supabase project: unknown.
    The discussion-loop rules forbid me from touching the live database and I
    have no read path that does not touch it. Only Dennis or a story agent
    with the Supabase connector can settle this.
G2. Supabase resource indicators / audience validation for the MCP endpoint
    (#40's optional clause): I found no implementation and no statement that
    Supabase supports it. Unresolved either way.
G3. #43's "rotate-to-portrait on the refined aspect": I did not re-verify the
    geometry myself; the builder's note says it was already correct.
G4. #38's caller decision and refresh button: do not exist anywhere I looked
    (branch and ~/harness/nfl-mcp). This is a real gap, not a missed search.

## 7. Bottom line for the round

The wave built the batch and I can vouch for the code half from my own runs.
The claim is far from its falsifier's done-state: 8/8 issues open (API,
2026-12-14), no PR, nothing merged, nothing deployed, migration 0013 not
applied live, #48's #10 still open on the harness, #38 missing its owner
decision and its caller, #37 missing the set_values path its own text names,
and #46 missing two named tests. The next useful step is mechanical, not
argument: open the PR from ovn/open-issues, merge it (it merges cleanly into
main and all sibling branches, 3.7), deploy, close the issues whose items are
done, and comment the not-done lists on the rest. A challenger should weigh
whether the batch's own definition tolerates partial closure (issues closed
with comments) or demands full item coverage.
