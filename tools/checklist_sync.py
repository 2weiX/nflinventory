#!/usr/bin/env python3
"""S17: fill the app's public.checklist_cache from the harness's cc catalog (issue #38, folded #66).

Runs on the harness with the cc venv:
    /home/dennis/collectingcards/.venv/bin/python tools/checklist_sync.py [--dry-run] [--set NAME]

- For each set the owner has cards in (public.cards: distinct year/brand/set_name), maps it to a cc
  product id (PRODUCTS below; the TS twin is lib/checklistProduct.ts and a test pins them together).
  Sets that do not map are reported and skipped, never guessed.
- Reads cc.variant for that product through cc_catalog.store.connect(read_only=True): the cc side is read-only.
- Writes ONLY public.checklist_cache, as the owner: same session identity as nfl_mcp.py (the three
  request.jwt.* settings), so user_id fills from request_user_id() and RLS sees the owner.
- Idempotent and non-destructive: per set, in one transaction, the owner's existing rows are matched on
  (card_key, parallel, subset) and updated in place; missing ones are inserted; nothing is ever deleted. The
  table has no unique key (one card number carries many parallels), so that rule is applied in the script;
  card_key is the generated column of migration 0006 (mirrored by card_key() here).
- Credentials come from ~/.hermes/.env at runtime (NFL_MCP_DB_URL, NFL_MCP_USER_ID); nothing is printed.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

CC_REPO = Path("/home/dennis/collectingcards")
ENV_FILE = Path.home() / ".hermes" / ".env"

# Every nfl product with a checklist in the cc catalog (mirror of CC_NFL_PRODUCTS in lib/checklistProduct.ts).
PRODUCTS = {
    "nfl_absolute_2025", "nfl_bowman_2026", "nfl_chrome-black_2025", "nfl_chrome_2024", "nfl_chrome_2025",
    "nfl_chrome_2026", "nfl_cosmic-chrome_2024", "nfl_cosmic-chrome_2025", "nfl_donruss_2022", "nfl_donruss_2025",
    "nfl_donruss_2026", "nfl_finest_2024", "nfl_finest_2025", "nfl_flagship_2026", "nfl_heritage_2026",
    "nfl_holiday_2026", "nfl_illusions_2021", "nfl_inception_2024", "nfl_inception_2026", "nfl_midnight_2024",
    "nfl_midnight_2026", "nfl_mosaic_2025", "nfl_optic_2023", "nfl_optic_2024", "nfl_optic_2025",
    "nfl_phoenix_2025", "nfl_prizm_2025", "nfl_resurgence_2025", "nfl_score_1990", "nfl_select_2025",
    "nfl_signature-class_2025", "nfl_zenith_2023", "nfl_zenith_2024",
}
BRAND_WORDS = {"topps", "panini", "upper", "deck", "bowman", "leaf", "fleer", "nfl", "football", "cards", "card"}


def line_slug(set_name: str) -> str:
    words = re.sub(r"[^a-z0-9]+", " ", set_name.lower()).split()
    rest = [w for w in words if w not in BRAND_WORDS and not re.fullmatch(r"(19|20)\d{2}", w)]
    if len(rest) > 1 and rest[0] == "donruss" and rest[1] == "optic":
        rest = rest[1:]
    return "-".join(rest)


def cc_product_id(set_name: str | None, year: int | None) -> str | None:
    if not set_name or not year:
        return None
    line = line_slug(set_name)
    pid = f"nfl_{line}_{year}" if line else None
    return pid if pid in PRODUCTS else None


def env_value(key: str) -> str:
    for line in ENV_FILE.read_text().splitlines():
        if line.startswith(key + "="):
            return line.split("=", 1)[1].strip()
    raise RuntimeError(f"{key} is not set in ~/.hermes/.env")


def set_key(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def card_key(s: str) -> str:
    """Mirror of checklist_cache.card_key (migration 0006) and lib/entry.ts cardKey()."""
    s = re.sub(r"^#", "", s.lower())
    s = re.sub(r"\s+", "", s)
    return re.sub(r"^0+(?=\d)", "", s)


def set_label(year: int, brand: str | None, name: str) -> str:
    """'2026 Topps Midnight': the brand is added only when the set name does not already carry it."""
    parts = [str(year)]
    if brand and brand.lower() not in name.lower():
        parts.append(brand)
    parts.append(name)
    return " ".join(parts)


def _text(v) -> str:
    if v is None:
        return ""
    if isinstance(v, (list, tuple)):
        return ", ".join(str(x) for x in v if x)
    if isinstance(v, str) and v.startswith("[") and v.endswith("]"):
        try:
            return ", ".join(str(x) for x in json.loads(v) if x)
        except ValueError:
            pass
    return str(v).strip()


def _flag(v) -> bool:
    return bool(v) and str(v).lower() not in ("false", "0", "none", "")


def _base(v) -> str | None:
    t = _text(v)
    return None if t.lower() in ("", "base", "none") else t


def checklist_rows(variants: list[dict], key: str, label: str) -> list[dict]:
    """cc.variant rows -> checklist_cache rows (without user_id/id/fetched_at: column defaults fill them)."""
    out: dict[tuple, dict] = {}
    for v in variants:
        no = _text(v.get("card_no"))
        players = _text(v.get("players"))
        if not no or not players:
            continue
        parallel = _base(v.get("parallel"))
        subset = _base(v.get("subset_code")) or _base(v.get("set_name"))
        run = v.get("print_run")
        row = {
            "set_key": key, "set_label": label, "card_no": no, "player_names": players, "team": None,
            "subset": subset, "parallel": parallel,
            "serial_to": int(run) if run not in (None, "") and int(run) > 0 else None,
            "is_rookie": _flag(v.get("rookie")), "is_auto": _flag(v.get("auto")),
            "is_patch": _flag(v.get("patch")) or _flag(v.get("relic")), "checklist_date": None,
        }
        out.setdefault(row_key(no, parallel, subset), row)
    return list(out.values())


def norm_name(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def match_cards(cards: list[dict], rows: list[dict]) -> tuple[int, list[dict]]:
    """Cards (card_number, player_names) that join a checklist row on card_key + player containment."""
    by_no: dict[str, list[str]] = {}
    for r in rows:
        by_no.setdefault(card_key(r["card_no"]), []).append(norm_name(r["player_names"]))
    hit, miss = 0, []
    for c in cards:
        p = norm_name(c["player_names"] or "")
        if p and any(p in q or q in p for q in by_no.get(card_key(c["card_number"] or ""), [])):
            hit += 1
        else:
            miss.append(c)
    return hit, miss


def fetch_variants(product_id: str) -> list[dict]:
    sys.path.insert(0, str(CC_REPO))
    from cc_catalog import store  # noqa: PLC0415  (only exists on the harness)

    conn = store.connect(read_only=True)
    try:
        cur = conn.cursor()
        cur.execute("select * from cc.variant where product_id = %s", (product_id,))
        names = [d[0] for d in cur.description]
        return [dict(zip(names, r)) if not isinstance(r, dict) else r for r in cur.fetchall()]
    finally:
        conn.close()


def app_connection(user_id: str | None = None):
    from psycopg import connect  # noqa: PLC0415
    from psycopg.rows import dict_row  # noqa: PLC0415

    if not user_id:
        user_id = env_value("NFL_MCP_USER_ID")
    import re as _re
    if not _re.fullmatch(r"[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", user_id):
        raise SystemExit("--user must be the app user uuid (Authentication -> Users)")
    uid = user_id
    if not re.fullmatch(r"[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", uid):
        raise RuntimeError("NFL_MCP_USER_ID must be the user's uuid")
    conn = connect(env_value("NFL_MCP_DB_URL"), options="-c statement_timeout=60000", row_factory=dict_row)
    with conn.cursor() as cur:  # identify as the owner, exactly like nfl_mcp.py
        cur.execute(
            "select set_config('request.jwt.claims', %s, false),"
            "       set_config('request.jwt.claim.sub', %s, false),"
            "       set_config('request.jwt.claim.role', 'authenticated', false)",
            (json.dumps({"sub": uid, "role": "authenticated"}), uid))
    conn.prepare_threshold = None  # the per-set loops would clash prepared statements otherwise
    return conn


COLS = ["set_key", "set_label", "card_no", "player_names", "team", "subset", "parallel", "serial_to",
        "is_rookie", "is_auto", "is_patch", "checklist_date"]


def row_key(card_no: str, parallel: str | None, subset: str | None) -> tuple:
    """The dedupe rule, shared by checklist_rows() and write_rows(): (card_key, parallel, subset), case-folded."""
    return (card_key(card_no), (parallel or "").lower(), (subset or "").lower())


UPDATE_COLS = [c for c in COLS if c not in ("set_key",)]


def write_rows(conn, key: str, rows: list[dict]) -> tuple[int, int]:
    """Idempotent upsert of one set into checklist_cache; returns (inserted, updated). Never deletes.

    The table has no unique key, so the owner's existing rows for the set are matched on row_key(): a match is
    updated in place (by id), a miss is inserted. Rows the catalog no longer carries are left alone."""
    inserted = updated = 0
    with conn.cursor() as cur:
        cur.execute("select id, card_no, parallel, subset from public.checklist_cache "
                    "where set_key = %s and user_id = public.request_user_id() order by fetched_at, id", (key,))
        existing: dict[tuple, str] = {}
        for e in cur.fetchall():
            existing.setdefault(row_key(e["card_no"], e["parallel"], e["subset"]), e["id"])
        for r in rows:
            found = existing.get(row_key(r["card_no"], r["parallel"], r["subset"]))
            if found:
                cur.execute(
                    f"update public.checklist_cache set {', '.join(c + ' = %s' for c in UPDATE_COLS)}, fetched_at = now() "
                    "where id = %s and user_id = public.request_user_id()",
                    [r[c] for c in UPDATE_COLS] + [found])
                updated += 1
            else:
                cur.execute(
                    f"insert into public.checklist_cache ({', '.join(COLS)}) values ({', '.join('%s' for _ in COLS)})",
                    [r[c] for c in COLS])
                inserted += 1
    conn.commit()
    return inserted, updated


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="print what would be written, write nothing")
    ap.add_argument("--set", dest="only", help="only this app set (set_name, case-insensitive)")
    ap.add_argument("--user", dest="user_id", help="act as this app user uuid (default: NFL_MCP_USER_ID) - two owners run two inventories on this app")
    args = ap.parse_args(argv)

    conn = app_connection(args.user_id)
    try:
        with conn.cursor() as cur:
            cur.execute("select year, brand, set_name from public.cards where year is not null and set_name is not null "
                        "group by year, brand, set_name order by year, set_name")
            sets = cur.fetchall()
        unknown = []
        for s in sets:
            if args.only and s["set_name"].lower() != args.only.lower():
                continue
            pid = cc_product_id(s["set_name"], s["year"])
            label = set_label(s["year"], s["brand"], s["set_name"])
            if not pid:
                unknown.append(label)
                continue
            rows = checklist_rows(fetch_variants(pid), set_key(label), label)
            with conn.cursor() as cur:
                cur.execute("select card_number, player_names from public.cards where year = %s and set_name = %s",
                            (s["year"], s["set_name"]))
                cards = cur.fetchall()
            hit, miss = match_cards(cards, rows)
            verb = "would write" if args.dry_run else "processed"
            print(f"{label}: {pid} -> {verb} {len(rows)} rows; owner cards resolving: {hit}/{len(cards)}")
            for m in miss:
                print(f"  no checklist row: #{m['card_number']} {m['player_names']}")
            if rows and not args.dry_run:
                ins, upd = write_rows(conn, set_key(label), rows)
                print(f"  {label}: inserted {ins}, updated {upd}")
        for u in unknown:
            print(f"unknown set (no cc product, skipped): {u}")
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
