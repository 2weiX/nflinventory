# Board ingest (S16)

The Hermes harness scrapes Whatnot boards (read-only), prices them with the football MCP, and pushes the result here.
The app stores and shows it. **The app does no scraping and no pricing maths** (it derives only the screen numbers: effective
ask, edge, buy flag, whole-board ratio, data age).

## Setup

| Variable | Where | What |
|---|---|---|
| `INGEST_TOKEN` | Vercel (production, server-only) **and** the harness (`~/.hermes/.env`) | a long random value, e.g. `openssl rand -hex 32` (64 characters). Never committed, never `NEXT_PUBLIC_*`. Unset = both endpoints answer 503. |
| `OWNER_USER_ID` | Vercel | the uuid of Dennis's Supabase user (Authentication > Users). Ingested rows are written as this user. |
| `SUPABASE_SECRET_KEY` | Vercel | the Supabase secret key, used on the server only. |

Migration `0016_boards.sql` creates `boards`, `board_spots`, `board_requests`, `board_buys` and the `ingest_boards` function.
Row-level security: the owner **reads** boards and spots; only the server (secret key) writes them. Requests and purchases
are the owner's own rows.

## `POST /api/ingest/boards`

Header `Authorization: Bearer <INGEST_TOKEN>`, JSON body. The whole push is validated first and written in **one
transaction**: it is stored completely or not at all. Idempotent per `break_id`: resending a board updates it and **replaces its
spots**. (A bought spot, `board_buys`, survives a resend.) Spots are keyed by their **index in the array**, never by name.

| Status | Meaning |
|---|---|
| 200 `{ ok, boards, spots }` | stored |
| 400 `{ error, message, errors[] }` | invalid: unknown `version`, malformed board, empty `spots`, duplicate `break_id`. `errors` lists every problem. Nothing was written. |
| 401 | missing or wrong token |
| 413 | body over 4 MB |
| 503 | server not configured (`INGEST_TOKEN`, `OWNER_USER_ID` or `SUPABASE_SECRET_KEY` missing) |
| 500 | database error; nothing was written, retry |

### Payload, `version: 1`

```json
{
  "version": 1,
  "boards": [{
    "break_id": "6155252", "url": "https://www.whatnot.com/...", "seller": "zo20rips",
    "title": "...", "product": "2026 Topps Inception", "box_kind": "hobby", "boxes": 4,
    "mechanic": "auction|list|rtb|rtb-div", "currency": "EUR", "starts_at": "2026-11-22T19:00:00Z",
    "sold_out": false, "box_cost_cents": 21900,
    "model": "breakwatch min(fair_retail,fair_sold) v3", "priced_at": "2026-11-21T22:00:00Z",
    "status": "live", "volatile": true, "classification": "hand-veto", "discount": 0.2,
    "spots": [{ "name": "Las Vegas Raiders", "kind": "team|team-player|team-others|multi-team|blank|division",
                "product": null, "ask_cents": 3100, "sold_cents": null, "room_cents": 2850, "room_n": 27,
                "card_cents": 2400, "card_coverage": 0.62, "max_bid_cents": 2400 }]
  }]
}
```

Required per board: `break_id` (letters, digits, `-`, `_`), `seller`, `product`, `boxes` (integer >= 1), `mechanic`, `currency`
(3 letters), `priced_at`, and a **non-empty** `spots` array (a board scraped before its spots were listed is rejected, and its
request stays `waiting`). Everything else is optional (`null` or absent). Up to 50 boards per push, 500 spots per board.
Money is **integer cents** in the board's own `currency`; nothing is converted. A field that is present must have the right
type: a malformed value is a 400, never silently dropped.

Fields beyond the original contract (all optional, still version 1):

| Field | Why |
|---|---|
| `status` | Whatnot's board status (`scheduled`, `live`, `completed`, `cancelled`, ...). Drives the boards-list scope (upcoming/live only) and the "refunded / never ran" label on a bought spot of a cancelled board. |
| `volatile` | `true` when the board was priced while live (asks move every minute). The data-age warning then fires after 15 minutes instead of 2 hours. |
| `classification` | breakdata's provenance flag, `hand-veto` or `category-inherited` (division boards). The UI labels the confidence. |
| `discount` | The seller's standing discount as a fraction (`0.2`), a per-seller harness setting. `ask_cents` stays the posted ask; the app shows the **effective ask** `ask x (1 - discount)`, and edge and flags use it. |
| spot `product` | per-spot product override on mixed-product boards (the board keeps the majority product). |
| spot `kind: "division"` | division spots such as `AFC North`. |

How the screens use the numbers: **edge** = `max_bid_cents` - effective ask (sold price once sold). A **buy flag** needs
a `card_cents`, an open spot (no `sold_cents`), a board that is not cancelled, and edge > 0. With `card_cents: null` the spot shows
"unpriced" and is never flagged; with no `max_bid_cents` the app falls back to `room_cents` - 2.00 (shown as "est."). **Board ratio** =
total asks / (`boxes` x `box_cost_cents`).

## `GET /api/ingest/requests`

Same token. Returns the pasted links waiting to be priced: `{ "requests": [{ "break_id", "url", "created_at" }] }`.
A request flips to `priced` by itself when a board with that `break_id` is ingested. If the harness cannot price one:

`POST /api/ingest/requests` with `{ "break_id": "6155252", "status": "failed", "reason": "board not found" }` marks it
`failed` (the app shows the reason). Pasting the link again puts it back to `waiting`.

## curl, for the harness

```sh
export APP=https://nflinventory-weld.vercel.app
export INGEST_TOKEN=...   # the same value as in Vercel

# what is waiting?
curl -s -H "Authorization: Bearer $INGEST_TOKEN" "$APP/api/ingest/requests"

# push priced boards
curl -s -X POST "$APP/api/ingest/boards" \
  -H "Authorization: Bearer $INGEST_TOKEN" -H "content-type: application/json" \
  --data @boards.json
```

`tools/ingest_sample.mjs` posts a sample board (and prints what the app answers):
`APP=http://localhost:3000 INGEST_TOKEN=... node tools/ingest_sample.mjs`.

## Pacing (edge case 11)

The football MCP allows 20 requests a minute: a 32-spot board is about 2 minutes of pacing, a 10-board batch about 20 minutes.
The hourly run must budget for that, or boards go stale in the queue. Push each board as soon as it is priced (one board per
POST is fine) rather than one big batch at the end: the app's data-age warning counts from the last push.
