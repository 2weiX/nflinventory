---
claim: C017-code-survey-fable-reads-the-whole-app-fo
author: fable (claude-sonnet-5-5 via Claude Code CLI, dispatched by Ultron)
date: 2026-12-17
type: advisory
---

## Advice on Q1 - HARNESS_SCAN_URL shape

**Recommendation.** Keep the env var as the full endpoint (it ends in `/mcp`). Change the one caller that differs,
and put the URL handling in one small function so nobody can get it wrong again. Concretely: make `callHarnessTool`
stop appending `/mcp`, but do it behind a normalizer (c) so a base URL still works. Add the accept header (d).
Do not change the Vercel value until the check below is done.

**What the code does today (verified).**
- Bare (`url` used as-is): `lib/scanHandler.ts:51` (scan_feedback), `:171` (scan_sheet), `lib/lotMcp.ts:16`
  (lot tools), `lib/salesSync.ts:53` (ebay_import_sales), `app/api/card-photos/route.ts:15` (store_card_photo).
- Appends: `lib/scanHandler.ts:98` posts to `${url without trailing /}/mcp`. It serves pair_sheets, read_pair and
  split_pair_start/status/collect (`:117`, `:127`, `:138`).
- `.env.example:24` documents the full endpoint (`https://<host>/cc/mcp`). Five of six callers and the docs agree.
- Tests pin both shapes (base at `lib/scanHandler.test.ts:202`, `.../mcp` elsewhere), so they would not notice drift.

**What I could not verify.** The value in Vercel. There is a tension in the dispatcher's evidence: if production were
the full endpoint, `callHarnessTool` would post to `.../mcp/mcp`, yet pairing (which uses it) is reported working.
Either (1) the harness also answers `/mcp/mcp`, or (2) Vercel holds a base URL and the five bare callers (including
scan_sheet) are the broken ones (unlikely), or (3) the harness env value is not the Vercel one. Cheap check: read the
value in Vercel > Settings > Environment Variables, and grep the harness log for `POST .../mcp/mcp`.

**Options and consequences.**
- (a1) Full endpoint, fix `callHarnessTool` alone (drop the `/mcp`). If production holds the full endpoint: pairing
  and split jobs go from `/mcp/mcp` to `/mcp`; fine if the harness serves it (it must, scan_sheet uses it). If
  production actually holds a base URL: all five bare callers are already broken today, and this change breaks pairing
  too - everything is down. This is the risk of a bare switch.
- (a2) Base URL, add `/mcp` in the five bare callers. Changes five files, and requires changing the Vercel value and
  `.env.example`. If production holds the full endpoint, scanning, lots, sales sync and photos all post to `/mcp/mcp`
  and fail until the value is changed. More blast radius for no gain.
- (c) Normalizer, both shapes work. One function `harnessEndpoint(env)` (new `lib/harnessUrl.ts` + test): trim, strip
  trailing slashes, append `/mcp` only if the path does not already end in `/mcp`. All six callers use it. Consequence:
  the production value stops mattering as long as it is either shape, so the unverified assumption above no longer
  decides whether the deploy breaks. Cost: ~10 lines and one assumption - the real endpoint path ends in `/mcp`
  (`/cc/mcp`, `/nfl/mcp` both do). A value ending in anything else would get `/mcp` appended; that would be a
  misconfiguration anyway.
- (d) Accept header. `callHarnessTool` (`:100`) sends no `accept: application/json, text/event-stream`; the other five
  do. A streamable-HTTP server may answer 406 without it. It works today, so this is latent. Adding it is safe, but note `callHarnessTool` calls `res.json()` (`:104`)
  while the bare callers parse SSE (`scanHandler.ts:184+`, `salesSync.ts:63-74`). If the harness answers SSE once the
  header is present, `res.json()` fails and returns null, and the call throws "failed: HTTP 200". So: add the header
  AND read the body as text with the same JSON-or-SSE parse the others use, or leave the header out. Do not add only
  the header.

**Minimal change set (recommended: c + d, in this order, one PR).**
1. New `lib/harnessUrl.ts` with `harnessEndpoint(env)`; `lib/harnessUrl.test.ts` covering: full endpoint, base,
   trailing slash, `/mcp/`, empty.
2. Replace the url use at `lib/scanHandler.ts:44,51`, `:95,98`, `:155,171`, `lib/lotMcp.ts:11,16`,
   `lib/salesSync.ts:48,53`, `app/api/card-photos/route.ts:12,15`. Keep the existing "not set" errors.
3. `lib/scanHandler.ts:100`: add the accept header and share the JSON-or-SSE body parser with `salesSync.ts`.
4. `.env.example:24`: say both shapes are accepted, full endpoint preferred.
5. Test the request URL of each caller with each shape (hermetic).

## Advice on Q8 - RLS test coverage

**Recommendation.** Do (a) yes, (b) yes with a plain `postgres` service container plus a small Supabase shim,
(c) the minimal version below, in that order of value: first stop CI from silently skipping, then add the six tables.

**What the files show (verified).**
- `.github/workflows/ci.yml` runs `npm test`, typecheck, build; it never sets `RLS_TEST_DB_URL` or starts a database.
- `lib/rls.test.ts:66-68` skips both live tests when that variable is unset. So in CI the live RLS test and the
  mutation test (`:77-88`, drops a policy and requires red) never run. Only the static migration-text checks
  (`:22-64`) run. That is the real "vacuous pass": CI is green with zero SQL executed.
- `supabase/tests/rls.sql` already fails if any table with a `user_id` has RLS off (`:27-33`), so new tables are
  covered for "RLS is on". Not covered: isolation behaviour. Seeds and the cross-read loop (`:16-24`, `:42`) list nine
  tables; missing: lot_cards, boards, board_spots, board_requests, board_buys, ebay_alerts, ebay_oauth_states.
  Headers (`rls.sql:2`, README) still say migrations 0001-0013; the files go to 0016.
- `tools/rls_live_test.py` runs against the production database (rolled back), reads credentials from
  `~/.hermes/.env`, and tests only cards/sales. Its weak spots: `:81-82` accepts ANY `psycopg.Error` as "refused" (a
  typo, a missing grant or a wrong column also passes); `:86-87` prints B's own-card count but never asserts it, so a
  total blackout of B still passes; B's identity is never confirmed after `as_user` (`:65`).

**(a) Fail loudly on a vacuous pass: worth it, cheap.**
- `rls_live_test.py:81`: catch only `psycopg.errors.InsufficientPrivilege` / `ForeignKeyViolation`/`CheckViolation`;
  anything else is a failure. Assert B's own-card count > 0 or print "SKIPPED" and exit 2 if B has none. Count the
  probes run and fail if fewer than expected. About 12 lines; it gets noisier on schema changes, which is the point.
- `lib/rls.test.ts:67-68`: when `process.env.CI` is set and `RLS_TEST_DB_URL` is not, fail instead of skip. This
  matters more than the Python change, because CI is where nobody looks.

**(b) CI with a postgres service container: right mechanism, with caveats.**
- Add `services: postgres: image: postgres:17` to the `test` job, a step applying a shim, then every
  `supabase/migrations/NNNN_*.sql` in order, then `RLS_TEST_DB_URL` for `npm test` (`rls.test.ts` already runs
  `rls.sql` and the mutations via `psql`). Filter with `^\d{4}_`: `apply_0003_to_0006.sql` would re-apply 0003-0006.
- The shim (new `supabase/tests/ci_bootstrap.sql`, ~15 lines): roles `anon`, `authenticated`, `service_role`
  (`0013:65` grants to `service_role`; `nfl_mcp` is optional, `0011:83`), `auth` schema, `auth.users(id uuid primary
  key, email text)`, `auth.uid()` reading the claim. Unverified: that 0001-0016 apply cleanly on stock Postgres
  (I did not read every line) and that ubuntu-latest has `psql`; the first CI run will tell.
- Maintenance cost: the shim is a hand-made imitation. It will not reproduce Supabase's lockdown that stops custom
  roles calling `auth.uid()` (the reason for 0007/0008/0014), so that bug class stays caught only by the static
  checks and the production-side Python script. Each new Supabase-specific dependency in a migration (a new schema,
  role, extension) means editing the shim, about once or twice a year at this repo's pace. The alternative
  (`supabase/postgres` image or `supabase start` in Actions) is more faithful but pulls many containers and minutes per
  push; I would not start there.
- Run time: roughly 30-60 s added per push (unverified estimate).

**(c) Minimal version that still catches real drift.**
1. `ci.yml` + `ci_bootstrap.sql` as above, plus the CI-must-not-skip rule. This alone turns on the existing rls.sql
   and its four mutation checks on every push.
2. Extend `rls.sql` with one generic loop, not per-table prose: seed one B row in each of the seven missing tables
   (needs parent rows: boards before board_spots; lot_cards needs B's lot `b2222...` and a card), then as A assert
   count 0 for B's rows, and an insert as B's user_id is refused. Exceptions to encode, not trip over:
   `ebay_alerts` rows with `user_id null` are visible to everyone by design (`0013:36`), so seed with B's id;
   `ebay_oauth_states` has a "no client access" policy (`0013:20`), so assert A sees 0 even of A's own rows;
   `boards` and `board_spots` have select policies only (`0016:84,88`), so assert A's INSERT fails. About 30 lines.
3. Fix the "0001-0013" wording (`rls.sql:2`, README). Keep `rls_live_test.py` as a production smoke check with the
   (a) fixes, not in CI (it needs the real DB).

## If we do nothing

**Q1.** Nothing breaks today if the evidence holds: the five bare callers work with a full-endpoint value and the
pair/split path works. What stays true: the next person who sets the variable to a base URL (a new environment, a
preview deploy, a harness host move) breaks five features at once or pairing alone, depending on which way they
guess, and the test suite stays green because it pins both shapes. The missing accept header stays a latent 406 risk
on the pair/split path if the harness ever becomes stricter. The survey's finding stays open and will be re-found.

**Q8.** The static checks keep catching a forgotten `ENABLE ROW LEVEL SECURITY`, a missing policy, a card FK that
loses its owner column and a `user_id` default that regresses. What they cannot catch: a policy that exists but is
wrong (for example `using (true)`) on lot_cards, boards, board_spots, board_requests, board_buys, ebay_alerts or
ebay_oauth_states. Those pass every check today, and CI shows green while skipping the SQL tests entirely. The Python
script keeps passing on any unexpected database error. Nothing gets slower; the cost is only that a data-leak
regression in a newer table would reach production undetected, and this app holds personal data.

## Dispatcher addendum (Ultron, 17 Dec, after the advice was written)

Fable's Q1 tension is SETTLED: the funnel answers a valid MCP `initialize` (HTTP 200,
real JSON-RPC result) on BOTH `https://<host>/nfl/mcp` AND `https://<host>/nfl/mcp/mcp`
(live probe, NFL_MCP_TOKEN auth, 17 Dec). So production holding the full-endpoint shape
and working pairing are compatible - `callHarnessTool`'s doubled `/mcp/mcp` happens to
be served. The append is fragile-by-luck, not correct-by-design; Fable's recommendation
(normalizer + drop the append + accept header) stands.
