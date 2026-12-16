#!/usr/bin/env python3
"""S16 harness half: price upcoming Whatnot boards from the breakdata scrape and push them to the app.

One run = one pass (cron-safe, every 30 minutes):
  1. read ~/breakdata-clone/breaks.csv + spots/<id>.csv + summaries/pricing_table.csv (read-only; never written)
  2. pick boards that are upcoming/live, not sold out, recently seen, plus the break ids Dennis pasted in the app
  3. assemble the version-1 payload (docs/INGEST.md), POST each board to $APP_URL/api/ingest/boards
  4. unchanged boards are a no-op until REFRESH_MINUTES passes (the app's data-age warning counts from the last push)

Pricing maths is NOT invented here: room_cents = the summaries' fair per-box median for product x box kind x team
(summaries/pricing_table.csv, from tools/fair_price.py) x the board's box count. The summaries carry no card values
(those come from the football MCP's `pc`, which a cron job cannot call), so card_cents / max_bid_cents stay null:
the app shows "unpriced", falls back to room - 2.00 for the edge and never flags a buy on a null value.
Card values come from a second step: the football MCP's `breaks` valuation table (fair value per box per team, "fair value
from card math"), one call per product x box kind (paced under the 20/min cap). card_cents = fair per box x boxes;
max_bid_cents = min(card value, room price) - MARGIN_CENTS, floored at 0. If the MCP is unreachable the boards still go out
with null card values (warning on stderr) and the next pass fills them in.

    python3 tools/board_pricer.py [--dry-run] [--only ID ...] [--max-age-days N]

Env: APP_URL (default production), INGEST_TOKEN, FOOTBALL_MCP_TOKEN, FOOTBALL_MCP_URL (default http://127.0.0.1:8742/mcp)
(tokens also read from ~/.hermes/.env; never printed), BREAKDATA_REPO. --no-card-values skips the MCP step.
Exit: 0 done / nothing to do, 1 the app answered 400/401 (body printed, no retry), 2 network or server error.
"""
import argparse
import csv
import hashlib
import json
import os
import re
import statistics
import time
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

DEFAULT_APP_URL = "https://nflinventory-weld.vercel.app"
ENV_FILE = os.path.expanduser("~/.hermes/.env")
DEFAULT_REPO = os.path.expanduser("~/breakdata-clone")
DEFAULT_STATE = os.path.expanduser("~/.cache/board_pricer_state.json")
MODEL = "breakdata room median per box v1"
REFRESH_MINUTES = 90          # re-push an unchanged board before the app's 2 h data-age warning fires
LIVE_REFRESH_MINUTES = 10     # live boards go stale in 15 minutes
MAX_AGE_DAYS = 3              # breaks.csv has no start time: "upcoming" = still open and first seen this recently
MAX_SPOTS = 500
MARGIN_CENTS = 200            # max bid = min(card value, room price) - 2.00, the app's own fallback margin
DEFAULT_MCP_URL = "http://127.0.0.1:8742/mcp"
MCP_PACE_SECONDS = 3.5        # the football MCP allows 20 requests a minute; each tool call is 1 request, the handshake 2

TEAMS = [
    "Arizona Cardinals", "Atlanta Falcons", "Baltimore Ravens", "Buffalo Bills",
    "Carolina Panthers", "Chicago Bears", "Cincinnati Bengals", "Cleveland Browns",
    "Dallas Cowboys", "Denver Broncos", "Detroit Lions", "Green Bay Packers",
    "Houston Texans", "Indianapolis Colts", "Jacksonville Jaguars", "Kansas City Chiefs",
    "Las Vegas Raiders", "Los Angeles Chargers", "Los Angeles Rams", "Miami Dolphins",
    "Minnesota Vikings", "New England Patriots", "New Orleans Saints", "New York Giants",
    "New York Jets", "Philadelphia Eagles", "Pittsburgh Steelers", "San Francisco 49ers",
    "Seattle Seahawks", "Tampa Bay Buccaneers", "Tennessee Titans", "Washington Commanders",
]
STATUS_MAP = {"filling": "scheduled", "breaking": "live", "completed": "completed",
              "cancelled": "cancelled", "deleted": "cancelled"}
KIND_WORDS = ("hobby", "jumbo", "mega", "blaster", "hanger", "value", "retail")


class PushError(Exception):
    def __init__(self, code, body):
        super().__init__(f"HTTP {code}")
        self.code, self.body = code, body


# ---------------------------------------------------------------- pure assembly (tested)

def cents(eur):
    """EUR (str/float) -> integer cents, None when empty or not a number."""
    try:
        if eur is None or str(eur).strip() == "":
            return None
        return int(round(float(eur) * 100))
    except ValueError:
        return None


def to_int(v):
    try:
        return int(float(v)) if str(v).strip() != "" else 0
    except ValueError:
        return 0


def is_sold_out(row):
    sold, filled, total = to_int(row["wn_sold_spot_count"]), to_int(row["wn_filled_break_spots"]), to_int(row["wn_total_break_spots"])
    return bool(sold) and sold == filled and (not total or filled >= total)


def mechanic(row):
    if row["wn_format"] == "RANDOM":
        return "rtb-div" if row["wn_spot_type"] == "DIVISION" else "rtb"
    return "auction" if row["wn_transaction_type"] == "AUCTION" else "list"


def box_count(row):
    """The ledger's box count, else '(30 BOXES)' / '12x boxes' from the title. None when unknown."""
    n = to_int(row.get("boxes", ""))
    if n >= 1:
        return n
    m = re.search(r"(\d{1,3})\s*x?\s*(?:boxe?s?|boxen)\b", row.get("title") or "", re.I)
    return int(m.group(1)) if m and int(m.group(1)) >= 1 else None


def kind_key(row):
    """Normalised box kind for the pricing table: hobby, jumbo, ... or 'mixed'. None when unknown."""
    raw = (row.get("box_kind") or "").strip().lower()
    if not raw:
        words = {w for w in KIND_WORDS if re.search(rf"\b{w}\b", (row.get("title") or "").lower())}
        return next(iter(words)) if len(words) == 1 else ("mixed" if words else None)
    if "mixed" in raw or "+" in raw:
        return "mixed"
    return raw.replace("retail ", "") if raw.startswith("retail ") and raw != "retail" else raw


def spot_kind(name, spot_type):
    """team | team-player | multi-team | division | blank, from the spot name and the board's spot type."""
    if spot_type == "DIVISION":
        return "division"
    hits = [t for t in TEAMS if t in name]
    if len(hits) > 1:
        return "multi-team"
    if name.startswith(hits[0] if hits else "\0"):
        rest = name[len(hits[0]):]
        return "team" if re.fullmatch(r"[\s\d#()\-./]*", rest) else "team-player"
    return "team-player" if hits else "blank"


def team_of(name):
    return next((t for t in TEAMS if name.startswith(t)), None)


def load_pricing_table(path):
    """{(product, kind, team): (median_eur_per_box, n_boards, calculable)}, keys lower-cased except team."""
    table = {}
    if not os.path.isfile(path):
        return table
    for r in csv.DictReader(open(path, newline="", encoding="utf-8")):
        try:
            key = (r["product"].lower(), r["box_kind"].lower(), r["team"])
            val = (float(r["eur_per_box_median"]), int(r["last90_n"] or 0) or int(r["n_boards"] or 0), r["calculable"])
            if key not in table or val[1] > table[key][1]:   # the table spells kinds both "Hobby" and "hobby": keep the better-evidenced row
                table[key] = val
        except (ValueError, KeyError):
            continue
    return table


def load_box_costs(path):
    """{(product_slug, format): median in-stock per_box_eur} from box_prices_latest.csv."""
    seen = {}
    if not os.path.isfile(path):
        return {}
    for r in csv.DictReader(open(path, newline="", encoding="utf-8")):
        if r.get("stock_class") != "in_stock":
            continue
        try:
            seen.setdefault((r["product"].lower(), r["format"].lower()), []).append(float(r["per_box_eur"]))
        except (ValueError, KeyError):
            continue
    return {k: statistics.median(v) for k, v in seen.items()}


def box_cost_cents(product, kind, costs):
    if not kind or not product:
        return None
    slug = re.sub(r"[^a-z0-9]+", "_", product.lower()).strip("_")
    for (p, f), eur in sorted(costs.items(), reverse=True):
        if f == kind and (p == slug or p.startswith(slug + "_")):
            return cents(eur)
    return None


def read_spots(path):
    if not os.path.isfile(path):
        return []
    return list(csv.DictReader(open(path, newline="", encoding="utf-8")))


def build_board(row, spots, table, costs, now):
    """One breaks.csv row + its spots rows -> (board dict | None, skip reason | None)."""
    boxes = box_count(row)
    if boxes is None:
        return None, "no box count in the ledger or title"
    if not spots:
        return None, "no spots listed yet"
    if len(spots) > MAX_SPOTS:
        return None, f"more than {MAX_SPOTS} spots"
    mech, kind, product = mechanic(row), kind_key(row), row["product"] or ""
    if not product:
        return None, "no product named"
    out = []
    for s in spots:
        name = (s.get("spot") or "").strip()[:200]
        sk = spot_kind(name, row["wn_spot_type"])
        price = cents(s.get("price"))
        sold = s.get("state") == "SOLD"
        spot = {"name": name, "kind": sk, "product": None, "ask_cents": price,
                "sold_cents": price if sold else None, "room_cents": None, "room_n": None,
                "card_cents": None, "card_coverage": None, "max_bid_cents": None}
        team = team_of(name)
        if mech != "rtb" and mech != "rtb-div" and sk == "team" and team and kind:
            hit = table.get((product.lower(), kind, team))
            if hit and hit[2] in ("yes", "thin"):
                spot["room_cents"] = int(round(hit[0] * boxes * 100))
                spot["room_n"] = hit[1]
        out.append(spot)
    status = STATUS_MAP.get(row["wn_status"], row["wn_status"] or None)
    return {
        "break_id": row["break_id"], "url": row.get("stream_url") or None, "seller": row["seller"] or "unknown",
        "title": (row.get("title") or "")[:300] or None, "product": product,
        "box_kind": (row.get("box_kind") or kind or None), "boxes": boxes, "mechanic": mech, "currency": "EUR",
        "starts_at": None, "sold_out": is_sold_out(row), "box_cost_cents": box_cost_cents(product, kind, costs),
        "model": MODEL, "priced_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "status": status,
        "volatile": status == "live", "classification": "hand-veto" if row["wn_spot_type"] == "DIVISION" else None,
        "discount": 0, "spots": out,
    }, None


def is_candidate(row, now, max_age_days=MAX_AGE_DAYS):
    """Upcoming or live, not sold out, seen recently. (Pasted links bypass this.)"""
    if row["wn_status"] not in ("filling", "breaking") or is_sold_out(row):
        return False
    seen = row.get("first_seen") or ""
    return bool(seen) and seen >= (now - timedelta(days=max_age_days)).date().isoformat()


def fingerprint(board):
    """Hash of everything but priced_at: equal fingerprints = unchanged board."""
    return hashlib.sha1(json.dumps({k: v for k, v in board.items() if k != "priced_at"}, sort_keys=True).encode()).hexdigest()


def needs_push(board, state, now, forced=False):
    prev = state.get(board["break_id"])
    if forced or not prev or prev.get("fp") != fingerprint(board):
        return True
    limit = LIVE_REFRESH_MINUTES if board["volatile"] else REFRESH_MINUTES
    return now - datetime.fromisoformat(prev["pushed_at"]) >= timedelta(minutes=limit)


def payload_for(boards):
    return {"version": 1, "boards": boards}


# ---------------------------------------------------------------- card values (football MCP `breaks`)

def _num(v):
    try:
        return float(str(v).replace(",", "").replace("$", "").replace("€", "").strip())
    except ValueError:
        return None


def parse_breaks(result):
    """MCP tool result -> {team: fair value in EUR per box}. Reads structuredContent rows when present,
    else the text table (pipe, tab or comma separated, header row first). The fair-value column is the first
    header starting with 'fair' (a header naming sold/room is the room price, not the card maths)."""
    rows = []
    sc = result.get("structuredContent")
    if isinstance(sc, dict):
        sc = next((v for v in sc.values() if isinstance(v, list)), sc)
    if isinstance(sc, list):
        rows = [r for r in sc if isinstance(r, dict)]
    if not rows:
        text = "\n".join(c.get("text", "") for c in result.get("content", []) if c.get("type") == "text")
        lines = [l for l in text.splitlines() if l.strip() and not re.fullmatch(r"[\s|:+\-=]+", l)]
        split = lambda l: [c.strip() for c in (l.strip().strip("|").split("|") if "|" in l else re.split(r"\t|,\s*(?=\S)", l))]
        for i, l in enumerate(lines):
            hdr = [h.lower() for h in split(l)]
            if any(h.startswith("fair") for h in hdr) and any("team" in h for h in hdr):
                rows = [dict(zip(hdr, split(x))) for x in lines[i + 1:]]
                break
    out = {}
    for r in rows:
        r = {str(k).lower(): v for k, v in r.items()}
        team_key = next((k for k in r if "team" in k), None)
        fair_keys = [k for k in r if k.startswith("fair")]
        fair_key = next((k for k in fair_keys if not re.search(r"sold|room", k)), fair_keys[0] if fair_keys else None)
        if team_key and fair_key and _num(r[fair_key]) is not None:
            team = next((t for t in TEAMS if t.lower() == str(r[team_key]).strip().lower()), None)
            if team:
                out[team] = _num(r[fair_key])
    return out


def card_values(team, boxes, fair_by_team, room_cents):
    """(card_cents, max_bid_cents) for a team spot; (None, None) when the valuation has no number for the team."""
    fair = fair_by_team.get(team)
    if not fair or fair <= 0:
        return None, None
    card = int(round(fair * boxes * 100))
    ceiling = min(card, room_cents) if room_cents else card
    return card, max(0, ceiling - MARGIN_CENTS)


def apply_card_values(board, fair_by_team):
    """Fill card_cents / max_bid_cents on a built board's named-team spots (in place); returns how many got values."""
    n = 0
    for s in board["spots"]:
        if s["kind"] != "team" or board["mechanic"] in ("rtb", "rtb-div"):
            continue
        team = team_of(s["name"])
        s["card_cents"], s["max_bid_cents"] = card_values(team, board["boxes"], fair_by_team, s["room_cents"]) if team else (None, None)
        n += s["card_cents"] is not None
    return n


class McpClient:
    """Minimal MCP streamable-HTTP client: initialize, then tools/call, paced under the server's rate cap."""

    def __init__(self, url, token, pace=MCP_PACE_SECONDS):
        self.url, self.token, self.pace, self.session, self.n, self.last = url, token, pace, None, 0, 0.0

    def _post(self, body):
        wait = self.pace - (time.monotonic() - self.last)
        if wait > 0:
            time.sleep(wait)
        headers = {"Authorization": f"Bearer {self.token}", "Content-Type": "application/json",
                   "Accept": "application/json, text/event-stream", "User-Agent": "board-pricer/1"}
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        req = urllib.request.Request(self.url, data=json.dumps(body).encode(), method="POST", headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                self.session = r.headers.get("Mcp-Session-Id") or self.session
                raw = r.read().decode()
                ctype = r.headers.get("Content-Type", "")
        except urllib.error.HTTPError as e:
            raise PushError(e.code, e.read().decode(errors="replace")[:500])
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise PushError(0, f"network error: {e}")
        finally:
            self.last = time.monotonic()
        if not raw.strip():
            return {}
        if "text/event-stream" in ctype:
            datas = [l[5:].strip() for l in raw.splitlines() if l.startswith("data:")]
            raw = next((d for d in reversed(datas) if '"result"' in d or '"error"' in d), datas[-1] if datas else "{}")
        msg = json.loads(raw)
        if "error" in msg:
            raise PushError(0, f"mcp error: {msg['error']}")
        return msg.get("result", {})

    def start(self):
        self._post({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "board-pricer", "version": "1"}}})
        self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def call(self, tool, arguments):
        if not self.session and not self.n:
            self.start()
        self.n += 1
        return self._post({"jsonrpc": "2.0", "id": self.n + 1, "method": "tools/call",
                           "params": {"name": tool, "arguments": arguments}})


def read_env_value(name, env=os.environ, env_file=None):
    env_file = env_file or ENV_FILE
    if env.get(name):
        return env[name].strip()
    try:
        for line in open(env_file):
            if line.startswith(name + "="):
                return line.split("=", 1)[1].strip().strip("'\"")
    except OSError:
        pass
    return None


class CardValues:
    """Fair value per box per team, fetched once per (product, box kind) per run. Failures are remembered, not retried."""

    def __init__(self, client):
        self.client, self.cache = client, {}

    def for_board(self, product, kind):
        if self.client is None or not kind or kind == "mixed":
            return {}
        key = (product.lower(), kind)
        if key not in self.cache:
            try:
                self.cache[key] = parse_breaks(self.client.call("breaks", {"product": product, "format": kind}))
            except (PushError, ValueError) as e:
                print(f"card values for {product} {kind}: {getattr(e, 'body', e)} - pushing without", file=sys.stderr)
                self.cache[key] = {}
            if not self.cache[key]:
                print(f"card values for {product} {kind}: none returned", file=sys.stderr)
        return self.cache[key]


# ---------------------------------------------------------------- io

def read_token(env=os.environ, env_file=None):
    return read_env_value("INGEST_TOKEN", env, env_file)


def call(app_url, token, method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(app_url.rstrip("/") + path, data=data, method=method, headers={
        "Authorization": f"Bearer {token}", "Content-Type": "application/json", "User-Agent": "board-pricer/1"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        raise PushError(e.code, e.read().decode(errors="replace")[:2000])
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise PushError(0, f"network error: {e}")


def load_state(path):
    try:
        return json.load(open(path))
    except (OSError, ValueError):
        return {}


def save_state(path, state):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp"
    json.dump(state, open(tmp, "w"))
    os.replace(tmp, path)


def run(args, now=None):
    now = now or datetime.now(timezone.utc)
    repo = args.repo
    rows = {r["break_id"]: r for r in csv.DictReader(open(os.path.join(repo, "breaks.csv"), newline="", encoding="utf-8"))}
    table = load_pricing_table(os.path.join(repo, "summaries", "pricing_table.csv"))
    costs = load_box_costs(os.path.join(repo, "summaries", "box_prices_latest.csv"))
    state = load_state(args.state)

    token = None
    if not args.dry_run or args.with_requests:
        token = read_token()
        if not token:
            print("INGEST_TOKEN is not set (env or ~/.hermes/.env)", file=sys.stderr)
            return 1
    requested = []
    if args.only:
        requested = list(args.only)
    elif token and not args.no_requests:
        try:
            requested = [q["break_id"] for q in call(args.app_url, token, "GET", "/api/ingest/requests").get("requests", [])]
        except PushError as e:
            print(f"requests: {e} {e.body}", file=sys.stderr)
            return 1 if e.code in (400, 401) else 2
    wanted = {bid: True for bid in requested}
    for bid, r in rows.items():
        if bid not in wanted and is_candidate(r, now, args.max_age_days):
            wanted[bid] = False
    mcp_token = None if args.no_card_values else (read_env_value("FOOTBALL_MCP_TOKEN") or read_env_value("CC_MCP_TOKEN"))  # the football price MCP is the cc-mcp; its token is CC_MCP_TOKEN
    if not args.no_card_values and not mcp_token:
        print("FOOTBALL_MCP_TOKEN is not set (env or ~/.hermes/.env): card values and max bids stay null", file=sys.stderr)
    values = CardValues(McpClient(read_env_value("FOOTBALL_MCP_URL") or DEFAULT_MCP_URL, mcp_token, args.mcp_pace) if mcp_token else None)
    pushed = skipped = 0
    for bid, forced in list(wanted.items())[: args.max_boards]:
        row = rows.get(bid)
        if row is None:
            print(f"{bid} not found in breakdata")
            if forced and token and not args.dry_run and not args.only:
                fail(args, token, bid, "board not found in the scrape yet - paste the link again later")
            continue
        board, why = build_board(row, read_spots(os.path.join(repo, row["spots_file"] or f"spots/{bid}.csv")), table, costs, now)
        if board is not None:
            apply_card_values(board, values.for_board(board["product"], kind_key(row)))
        if board is None:
            print(f"{bid} skipped: {why}")
            skipped += 1
            # spots not listed yet: the request stays waiting for the next pass (edge case 10); anything else is final
            if forced and token and not args.dry_run and not args.only and why != "no spots listed yet":
                fail(args, token, bid, why)
            continue
        priced = sum(1 for s in board["spots"] if s["room_cents"] is not None)
        valued = sum(1 for s in board["spots"] if s["card_cents"] is not None)
        line = f"{bid} {board['seller']} {board['product']} {board['boxes']}x {board['status']} spots={len(board['spots'])} room-priced={priced} card-valued={valued}"
        if args.dry_run:
            print(line + " (dry run)")
            print(json.dumps(payload_for([board]), indent=2))
            continue
        if not needs_push(board, state, now, forced):
            print(line + " unchanged, no-op")
            continue
        try:
            res = call(args.app_url, token, "POST", "/api/ingest/boards", payload_for([board]))
        except PushError as e:
            print(f"{line} push failed: {e} {e.body}", file=sys.stderr)
            return 1 if e.code in (400, 401) else 2
        state[bid] = {"fp": fingerprint(board), "pushed_at": now.isoformat()}
        save_state(args.state, state)
        pushed += 1
        print(f"{line} pushed ({res.get('spots', '?')} spots stored)")
    print(f"done: {pushed} pushed, {skipped} skipped, {len(wanted)} considered" + (" (dry run)" if args.dry_run else ""))
    return 0


def fail(args, token, bid, reason):
    try:
        call(args.app_url, token, "POST", "/api/ingest/requests", {"break_id": bid, "status": "failed", "reason": reason})
        print(f"{bid} request marked failed: {reason}")
    except PushError as e:
        print(f"{bid} could not mark request failed: {e} {e.body}", file=sys.stderr)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--dry-run", action="store_true", help="print payloads, push nothing, write no state")
    p.add_argument("--only", nargs="*", help="price just these break ids (no queue poll)")
    p.add_argument("--no-card-values", action="store_true", help="skip the football MCP step (card_cents / max_bid_cents null)")
    p.add_argument("--mcp-pace", type=float, default=MCP_PACE_SECONDS, help="seconds between football MCP requests")
    p.add_argument("--no-requests", action="store_true", help="do not poll the request queue")
    p.add_argument("--with-requests", action="store_true", help="with --dry-run: still read the queue (needs the token)")
    p.add_argument("--max-age-days", type=int, default=MAX_AGE_DAYS)
    p.add_argument("--max-boards", type=int, default=50)
    p.add_argument("--repo", default=os.environ.get("BREAKDATA_REPO", DEFAULT_REPO))
    p.add_argument("--state", default=DEFAULT_STATE)
    p.add_argument("--app-url", default=os.environ.get("APP_URL") or DEFAULT_APP_URL)
    return run(p.parse_args(argv))


if __name__ == "__main__":
    sys.exit(main())
