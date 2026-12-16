"""python3 -m unittest tools.test_board_pricer (payload assembly on real breakdata fixtures; fake HTTP server for auth)."""
import json
import os
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer

from tools import board_pricer as bp

FIX = os.path.join(os.path.dirname(__file__), "fixtures", "board_pricer")
NOW = datetime(2026, 11, 10, 12, 0, tzinfo=timezone.utc)
ROWS = {r["break_id"]: r for r in __import__("csv").DictReader(open(os.path.join(FIX, "breaks.csv"), newline=""))}
TABLE = bp.load_pricing_table(os.path.join(FIX, "summaries", "pricing_table.csv"))
COSTS = bp.load_box_costs(os.path.join(FIX, "summaries", "box_prices_latest.csv"))


def board(bid):
    return bp.build_board(ROWS[bid], bp.read_spots(os.path.join(FIX, ROWS[bid]["spots_file"])), TABLE, COSTS, NOW)


class Assembly(unittest.TestCase):
    def test_pick_your_team_board(self):
        b, why = board("6299790")
        self.assertIsNone(why)
        self.assertEqual((b["mechanic"], b["status"], b["boxes"], b["currency"], b["volatile"]), ("list", "scheduled", 2, "EUR", False))
        self.assertEqual(b["priced_at"], "2026-11-10T12:00:00Z")
        raiders = next(s for s in b["spots"] if s["name"] == "Las Vegas Raiders")
        # Inception hobby, Raiders: 53.00 EUR/box x 2 boxes (the better-evidenced of the 'Hobby'/'hobby' rows), 9 boards
        self.assertEqual((raiders["kind"], raiders["ask_cents"], raiders["room_cents"], raiders["room_n"]), ("team", 10900, 10600, 9))
        self.assertIsNone(raiders["card_cents"])
        self.assertIsNone(raiders["max_bid_cents"])
        self.assertEqual(next(s for s in b["spots"] if s["name"] == "#3")["kind"], "blank")
        self.assertEqual(next(s for s in b["spots"] if s["name"] == "#3")["room_cents"], None)

    def test_sold_spot_and_custom_board(self):
        b, _ = board("4719651")
        sold = [s for s in b["spots"] if s["sold_cents"] is not None]
        self.assertEqual(len(sold), 5)
        self.assertEqual(sold[0]["sold_cents"], sold[0]["ask_cents"])
        self.assertEqual(b["boxes"], 24)

    def test_random_board_has_no_room_price(self):
        b, _ = board("5493602")
        self.assertEqual(b["mechanic"], "rtb")
        self.assertTrue(all(s["room_cents"] is None for s in b["spots"]))
        self.assertIsNone(b["box_kind"])

    def test_payload_shape_matches_contract(self):
        b, _ = board("6299790")
        p = bp.payload_for([b])
        self.assertEqual(p["version"], 1)
        for k in ("break_id", "seller", "product", "boxes", "mechanic", "currency", "priced_at", "spots"):
            self.assertIn(k, b)
        self.assertIn(b["mechanic"], ("auction", "list", "rtb", "rtb-div"))
        for s in b["spots"]:
            self.assertIn(s["kind"], ("team", "team-player", "team-others", "multi-team", "blank", "division"))
            for k in ("ask_cents", "sold_cents", "room_cents", "room_n", "card_cents", "max_bid_cents"):
                self.assertTrue(s[k] is None or isinstance(s[k], int))
        json.dumps(p)

    def test_skips(self):
        row = dict(ROWS["6299790"], boxes="", title="no count here")
        self.assertEqual(bp.build_board(row, [{"spot": "x", "price": "1", "state": "OPEN"}], TABLE, COSTS, NOW)[1], "no box count in the ledger or title")
        self.assertEqual(bp.build_board(ROWS["6299790"], [], TABLE, COSTS, NOW)[1], "no spots listed yet")

    def test_helpers(self):
        self.assertEqual(bp.box_count({"boxes": "", "title": "Topps NFL Chrome 2026 (30 BOXES)"}), 30)
        self.assertEqual(bp.kind_key({"box_kind": "mixed hobby+jumbo", "title": ""}), "mixed")
        self.assertEqual(bp.kind_key({"box_kind": "", "title": "Flagship Jumbo PYT"}), "jumbo")
        self.assertEqual(bp.cents("12.5"), 1250)
        self.assertIsNone(bp.cents(""))
        self.assertEqual(bp.spot_kind("Kansas City Chiefs 2", "TEAM"), "team")
        self.assertEqual(bp.spot_kind("Kansas City Chiefs Mahomes", "CUSTOM"), "team-player")
        self.assertEqual(bp.spot_kind("AFC North", "DIVISION"), "division")
        self.assertEqual(bp.box_cost_cents("Flagship", "hobby", COSTS), 15500)   # median of the in-stock rows only

    def test_candidates_and_noop(self):
        self.assertTrue(bp.is_candidate(ROWS["6299790"], NOW, 3))                    # filling, seen 2026-11-09
        self.assertFalse(bp.is_candidate(ROWS["4719651"], NOW, 3))                   # seen months ago
        self.assertFalse(bp.is_candidate(ROWS["4627089"], NOW, 9999))                # completed
        b, _ = board("6299790")
        self.assertTrue(bp.needs_push(b, {}, NOW))
        state = {b["break_id"]: {"fp": bp.fingerprint(b), "pushed_at": NOW.isoformat()}}
        later = NOW.replace(hour=12, minute=30)
        self.assertFalse(bp.needs_push(dict(b, priced_at="x"), state, later))        # unchanged: no-op
        self.assertTrue(bp.needs_push(b, state, later, forced=True))
        self.assertTrue(bp.needs_push(b, state, NOW.replace(hour=14)))               # refresh before the 2 h warning
        changed = json.loads(json.dumps(b))
        changed["spots"][0]["ask_cents"] = 1
        self.assertTrue(bp.needs_push(changed, state, later))


BREAKS_TABLE = """| team | exp autos | fair value | room pays |
|---|---|---|---|
| Las Vegas Raiders | 0.4 | 40.00 | 55.00 |
| Kansas City Chiefs | 0.6 | 90.00 | 80.00 |
"""


class McpHandler(BaseHTTPRequestHandler):
    seen = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        McpHandler.seen.append((body.get("method"), self.headers.get("authorization"), self.headers.get("mcp-session-id"), body))
        if self.headers.get("authorization") != "Bearer mcp":
            self.send_response(401)
            self.send_header("content-length", "0")
            self.end_headers()
            return
        if "id" not in body:
            self.send_response(202)
            self.send_header("content-length", "0")
            self.end_headers()
            return
        res = {"protocolVersion": "2025-03-26"} if body["method"] == "initialize" else {"content": [{"type": "text", "text": BREAKS_TABLE}]}
        data = ("event: message\ndata: " + json.dumps({"jsonrpc": "2.0", "id": body["id"], "result": res}) + "\n\n").encode()
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("mcp-session-id", "sess1")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


class CardValueMath(unittest.TestCase):
    def test_parse_breaks_text_table_and_structured(self):
        want = {"Las Vegas Raiders": 40.0, "Kansas City Chiefs": 90.0}
        self.assertEqual(bp.parse_breaks({"content": [{"type": "text", "text": BREAKS_TABLE}]}), want)
        rows = [{"Team": "Las Vegas Raiders", "Fair value": 40, "Fair sold": 1}, {"Team": "Nobody FC", "Fair value": 5}]
        self.assertEqual(bp.parse_breaks({"structuredContent": {"rows": rows}, "content": []}), {"Las Vegas Raiders": 40.0})
        self.assertEqual(bp.parse_breaks({"content": [{"type": "text", "text": "no table"}]}), {})

    def test_card_value_and_max_bid(self):
        b, _ = board("6299790")      # 2 boxes; Raiders room price 10600
        self.assertEqual(bp.apply_card_values(b, {"Las Vegas Raiders": 40.0}), 1)
        r = next(s for s in b["spots"] if s["name"] == "Las Vegas Raiders")
        self.assertEqual((r["card_cents"], r["max_bid_cents"]), (8000, 7800))      # min(8000, 10600) - 200
        self.assertTrue(all(s["card_cents"] is None for s in b["spots"] if s is not r))
        self.assertEqual(bp.card_values("Kansas City Chiefs", 2, {"Kansas City Chiefs": 90.0}, 10600), (18000, 10400))
        self.assertEqual(bp.card_values("Kansas City Chiefs", 2, {"Kansas City Chiefs": 90.0}, None), (18000, 17800))
        self.assertEqual(bp.card_values("Kansas City Chiefs", 1, {}, 100), (None, None))
        self.assertEqual(bp.card_values("X", 1, {"X": 1.0}, None), (100, 0))        # floored at 0

    def test_random_board_gets_no_values(self):
        b, _ = board("5493602")
        self.assertEqual(bp.apply_card_values(b, {"Las Vegas Raiders": 40.0}), 0)


class Handler(BaseHTTPRequestHandler):
    seen = []

    def _reply(self):
        n = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(n) if n else b""
        auth = self.headers.get("authorization")
        Handler.seen.append((self.command, self.path, auth, body))
        if auth is None:
            code, out = 401, {"error": "unauthorized"}
        elif auth != "Bearer good":
            code, out = 401, {"error": "unauthorized", "message": "Missing or wrong ingest token."}
        elif self.path.endswith("/requests") and self.command == "GET":
            code, out = 200, {"requests": [{"break_id": "6299790", "url": None, "created_at": "x"}]}
        else:
            code, out = 200, {"ok": True, "boards": 1, "spots": 9}
        data = json.dumps(out).encode()
        self.send_response(code)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = _reply

    def log_message(self, *a):
        pass


class Http(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = HTTPServer(("127.0.0.1", 0), Handler)
        cls.url = f"http://127.0.0.1:{cls.srv.server_port}"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def setUp(self):
        Handler.seen = []
        self.tmp = tempfile.mkdtemp()

    def run_main(self, token, *extra):
        os.environ.pop("INGEST_TOKEN", None)
        os.environ.pop("FOOTBALL_MCP_TOKEN", None)
        os.environ.pop("FOOTBALL_MCP_URL", None)
        if token:
            os.environ["INGEST_TOKEN"] = token
        bp.ENV_FILE = os.path.join(self.tmp, "no.env")
        return bp.main(["--repo", FIX, "--app-url", self.url, "--state", os.path.join(self.tmp, "s.json"), "--max-age-days", "100000", *extra])

    def test_no_token_never_calls(self):
        self.assertEqual(self.run_main(None), 1)
        self.assertEqual(Handler.seen, [])

    def test_wrong_token_exits_nonzero_without_retry(self):
        self.assertEqual(self.run_main("bad"), 1)
        self.assertEqual(len(Handler.seen), 1)        # the queue poll, answered 401, no retry

    def test_good_token_pushes_then_noops(self):
        self.assertEqual(self.run_main("good"), 0)
        posts = [s for s in Handler.seen if s[0] == "POST"]
        self.assertTrue(posts and all(s[1] == "/api/ingest/boards" for s in posts))
        self.assertEqual(json.loads(posts[0][3])["version"], 1)
        self.assertEqual(len(posts), 3)   # 6299790 (requested), 4719651, 5493602 are open; 4627089 is completed
        Handler.seen = []
        self.run_main("good", "--no-requests")   # the app flips a request to priced itself, so the queue is empty now
        self.assertFalse([s for s in Handler.seen if s[0] == "POST"])   # unchanged -> no-op

    def test_card_values_from_football_mcp_reach_the_payload(self):
        mcp = HTTPServer(("127.0.0.1", 0), McpHandler)
        threading.Thread(target=mcp.serve_forever, daemon=True).start()
        McpHandler.seen = []
        try:
            self.assertEqual(self.run_main("good", "--no-requests", "--only", "6299790", "--mcp-pace", "0", "--dry-run"), 0)
            self.assertEqual(McpHandler.seen, [])      # token unset: no MCP calls, values stay null
            os.environ["FOOTBALL_MCP_TOKEN"] = "mcp"
            os.environ["FOOTBALL_MCP_URL"] = f"http://127.0.0.1:{mcp.server_port}/mcp"
            bp.ENV_FILE = os.path.join(self.tmp, "no.env")
            self.assertEqual(bp.main(["--repo", FIX, "--app-url", self.url, "--state", os.path.join(self.tmp, "s2.json"),
                                      "--only", "6299790", "--mcp-pace", "0"]), 0)
            sent = json.loads([s for s in Handler.seen if s[0] == "POST"][-1][3])["boards"][0]
            r = next(s for s in sent["spots"] if s["name"] == "Las Vegas Raiders")
            self.assertEqual((r["card_cents"], r["max_bid_cents"]), (8000, 7800))
            methods = [m[0] for m in McpHandler.seen]
            self.assertEqual(methods, ["initialize", "notifications/initialized", "tools/call"])
            self.assertEqual(McpHandler.seen[2][2], "sess1")
            self.assertEqual(McpHandler.seen[2][3]["params"], {"name": "breaks", "arguments": {"product": "Inception", "format": "hobby"}})
            # MCP down (wrong token): board still pushed, values null
            os.environ["FOOTBALL_MCP_TOKEN"] = "wrong"
            self.assertEqual(bp.main(["--repo", FIX, "--app-url", self.url, "--state", os.path.join(self.tmp, "s3.json"),
                                      "--only", "6299790", "--mcp-pace", "0"]), 0)
            sent = json.loads([s for s in Handler.seen if s[0] == "POST"][-1][3])["boards"][0]
            self.assertTrue(all(s["card_cents"] is None for s in sent["spots"]))
        finally:
            os.environ.pop("FOOTBALL_MCP_TOKEN", None)
            os.environ.pop("FOOTBALL_MCP_URL", None)
            mcp.shutdown()

    def test_dry_run_pushes_nothing(self):
        self.assertEqual(self.run_main(None, "--dry-run"), 0)
        self.assertEqual(Handler.seen, [])
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "s.json")))


if __name__ == "__main__":
    unittest.main()
