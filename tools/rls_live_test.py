#!/usr/bin/env python3
"""Live RLS test against the app database (the #46 residue item).

Proves, with real SQL on the production schema, that one account cannot see or
write another account's rows - inside one transaction that is always rolled back,
so the run changes nothing. Needs only the harness's NFL_MCP_DB_URL + the two
app user uuids (NFL_MCP_USER_ID + --user-b, default: the second account found in
ebay_tokens). Skip with a reason when either is missing.
"""
import os
import sys

import psycopg

DSN_FILE = os.path.expanduser("~/.hermes/.env")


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
            if cur.fetchone()[0] != 0:
                failures.append("visibility: user B can SELECT user A's card")
            # 2. user B cannot UPDATE user A's card
            cur.execute("update public.cards set notes = 'rls-test' where id::text = %s", (card_a[0],))
            n = cur.rowcount
            if n != 0:
                failures.append(f"write: user B UPDATEd user A's card ({n} rows)")
            # 3. user B cannot attach a sale to user A's card (RLS + the 0014 composite FK)
            cur.execute("savepoint rls_probe")
            try:
                cur.execute("insert into public.sales (card_id, user_id, channel, price_cents) values (%s, %s, 'ebay', 100)",
                            (card_a[0], user_b))
                if cur.rowcount != 0:
                    failures.append("write: user B INSERTed a sale on user A's card")
            except psycopg.Error:
                pass  # refused: the expected outcome
            finally:
                cur.execute("rollback to savepoint rls_probe")  # the refusal aborts the tx; continue cleanly
            # 4. user B's own rows are still readable (isolation, not a blackout)
            cur.execute("select count(*) from public.cards where user_id::text = %s", (user_b,))
            print(f"user B sees own cards: {cur.fetchone()[0]}")
        cur.execute("rollback")
        print("transaction rolled back - nothing was written")
    finally:
        conn.close()
    if failures:
        for f in failures:
            print("FAIL:", f)
        return 1
    print("PASS: user B cannot see or write user A's rows; both identities isolated")
    return 0


if __name__ == "__main__":
    sys.exit(main())
