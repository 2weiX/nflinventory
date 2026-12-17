# Database tests

`rls.sql` is the row-level-security test: two throwaway users, one card each, then as user A (role `authenticated`,
claims set transaction-locally the way PostgREST sets them) it asserts that B's rows are invisible in every table (incl. lot_cards, the board tables, ebay_alerts - whose ownerless rows are visible
to everyone by design - and ebay_oauth_states, which users cannot read at all), that boards/board_spots are select-only,
that A cannot insert, update, delete or reassign rows as B, that a row of A's cannot point at B's card (composite
card/owner foreign keys), that `user_id` defaults to the caller, that a request with no claim sees nothing, that one
card has at most one live eBay draft, and the `cards.unverified` lifecycle. Everything runs in one transaction that
ends in `ROLLBACK`.

## Run it (the local gate)

Needs a Postgres with `supabase/migrations/0001`..`0016` applied and Supabase's `anon`/`authenticated` roles and
`auth.users` table - a Supabase **branch** or a local `supabase start`, not the production project (it only rolls
back what it creates, but a test should not run against data you care about).

```
RLS_TEST_DB_URL=postgres://... npm test          # lib/rls.test.ts and lib/entryParity.test.ts use it
psql "$RLS_TEST_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql   # just the SQL
```

Without `RLS_TEST_DB_URL` (or without `psql`) the live tests are skipped locally, but **in CI (`CI` set) they fail
instead of skipping** - CI starts a postgres service, applies a minimal Supabase shim and every numbered migration, and
sets `RLS_TEST_DB_URL` (see `.github/workflows/ci.yml`); `apply_0003_to_0006.sql` is not numbered and is not applied.
The static checks in `lib/rls.test.ts` run in every `npm test`; the static checks in `lib/rls.test.ts`
fail if a table with a `user_id` loses its RLS switch or policy, a `card_id`
foreign key loses its owner column, or a `user_id` default goes back to `auth.uid()`.

`lib/rls.test.ts` also proves the test can fail: it re-runs the script with a policy dropped, RLS switched off and the
owner foreign key removed (inside the same rolled-back transaction) and requires a non-zero exit each time.

## The `cards.unverified` lifecycle

Set by mass entry and by a scan that matched no checklist row. Cleared by the database (trigger
`cards_clear_unverified`) when the owner edits the card's identity - player, number, set, year or brand - to a
complete one (real player name, number and set); or explicitly (card page button, MCP `update_card unverified:false`).
An edit never sets it again.
