#!/usr/bin/env python3
"""Live RLS test against the app database (the #46 residue item).

Proves, with real SQL on the production schema, that one account cannot see or
write another account's rows - inside one transaction that is always rolled back,
so the run changes nothing. Needs only the harness's NFL_MCP_DB_URL + the two
app user uuids (NFL_MCP_USER_ID + argv[1], default: the second account found in
ebay_tokens). Exits 1 on any failure.

Fail-loud rules (C019):
  * an expected refusal is exactly InsufficientPrivilege (RLS) or ForeignKeyViolation (the 0014 composite
    card/owner FK); any other database error (a typo, a wrong column) is a FAILURE, never a pass;
  * user B must own at least one card, otherwise the "B can still read their own rows" probe cannot tell
    isolation from a blackout: that is a FAILURE, not a skip (a user with no cards cannot prove anything);
  * after every identity switch the claim is read back and must be the intended user;
  * the run counts its probes and fails if fewer than EXPECTED_PROBES executed.
"""
import os
import sys

import psycopg

DSN_FILE = os.path.expanduser("~/.hermes/.env")
EXPECTED_PROBES = 4  # B cannot see A's card, cannot update it, cannot attach a sale to it, and still sees their own cards


def env(key: str) -> str:
    for line in open(DSN_FILE, encoding="utf-8"):
        if line.startswith(key + "="):
            return line.split("=", 1)[1].strip()
    raise SystemExit(f"{key} missing from {DSN_FILE}")


def as_user(cur, uid: str) -> None:
    """Identify as an app user the way PostgREST/the nfl-mcp do."""
    cur.execute(
        "select set_config('request.jwt.claims', %s, false),"
        "       set_config('request.jwt.claim.sub', %s, false),"
        "       set_config('request.jwt.claim.role', 'authenticated', false)",
        (f'{{"sub": "{uid}", "role": "authenticated"}}', uid),
    )
    # read the identity back: the switch must have taken effect, or every probe below proves nothing
    cur.execute("select current_setting('request.jwt.claim.sub', true), public.request_user_id()::text")
    claim, resolved = cur.fetchone()
    if claim != uid or resolved != uid:
        raise SystemExit(f"FAIL: identity switch to {uid} did not take effect (claim={claim!r}, request_user_id()={resolved!r})")


def main() -> int:
    dsn = env("NFL_MCP_DB_URL")
    user_a = env("NFL_MCP_USER_ID")
    user_b = sys.argv[1] if len(sys.argv) > 1 else None
    if not user_b:
        conn = psycopg.connect(dsn, connect_timeout=15)
        with conn.cursor() as cur:
            cur.execute("select user_id::text from public.ebay_tokens limit 1")
            row = cur.fetchone()
        conn.close()
        if not row:
            raise SystemExit("no second user found (ebay_tokens is empty); pass the second user uuid as argv[1]")
        user_b = row[0]
    print(f"user A (primary): {user_a}\nuser B (second):  {user_b}")

    conn = psycopg.connect(dsn, connect_timeout=15)
    failures: list[str] = []
    probes = 0
    try:
        cur = conn.cursor()
        cur.execute("begin")
        as_user(cur, user_a)
        cur.execute("select auth.uid()::text")
        if cur.fetchone()[0] != user_a:
            failures.append("identity: auth.uid() did not resolve to user A")
        cur.execute("select id::text, player_names from public.cards where user_id::text = %s order by created_at limit 1", (user_a,))
        card_a = cur.fetchone()
        if not card_a:
            failures.append("setup: user A has no card to test with")
        if card_a:
            # 1. user B cannot SEE user A's card
            as_user(cur, user_b)
            cur.execute("select count(*) from public.cards where id::text = %s", (card_a[0],))
            probes += 1
            if cur.fetchone()[0] != 0:
                failures.append("visibility: user B can SELECT user A's card")
            # 2. user B cannot UPDATE user A's card
            cur.execute("update public.cards set notes = 'rls-test' where id::text = %s", (card_a[0],))
            n = cur.rowcount
            probes += 1
            if n != 0:
                failures.append(f"write: user B UPDATEd user A's card ({n} rows)")
            # 3. user B cannot attach a sale to user A's card (RLS + the 0014 composite FK)
            cur.execute("savepoint rls_probe")
            try:
                cur.execute("insert into public.sales (card_id, user_id, channel, price_cents) values (%s, %s, 'ebay', 100)",
                            (card_a[0], user_b))
                if cur.rowcount != 0:
                    failures.append("write: user B INSERTed a sale on user A's card")
                probes += 1
            except (psycopg.errors.InsufficientPrivilege, psycopg.errors.ForeignKeyViolation):
                probes += 1  # refused by RLS or by the composite owner FK: the expected outcome
            except psycopg.Error as e:
                failures.append(f"write: the sale insert failed for an unexpected reason (not a refusal): {type(e).__name__}: {e}")
            finally:
                cur.execute("rollback to savepoint rls_probe")  # the refusal aborts the tx; continue cleanly
            # 4. user B's own rows are still readable (isolation, not a blackout)
            cur.execute("select count(*) from public.cards where user_id::text = %s", (user_b,))
            own = cur.fetchone()[0]
            probes += 1
            print(f"user B sees own cards: {own}")
            if own <= 0:
                failures.append("blackout: user B sees none of their own cards (or has none): isolation cannot be told from a lockout")
        cur.execute("rollback")
        print("transaction rolled back - nothing was written")
    finally:
        conn.close()
    if probes < EXPECTED_PROBES:
        failures.append(f"probes: only {probes} of {EXPECTED_PROBES} expected probes ran")
    if failures:
        for f in failures:
            print("FAIL:", f)
        return 1
    print(f"PASS ({probes}/{EXPECTED_PROBES} probes): user B cannot see or write user A's rows; both identities isolated")
    return 0


if __name__ == "__main__":
    sys.exit(main())
