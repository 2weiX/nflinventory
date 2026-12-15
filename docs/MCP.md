# Inventory MCP server

Endpoint: `https://nflinventory-weld.vercel.app/api/mcp` (Streamable HTTP, stateless, POST only).

## Auth
Every request needs `Authorization: Bearer <Supabase access token>`. The server checks the token with Supabase Auth
and runs each tool with that token on the publishable key, so row-level security limits every query to the signed-in
user's own rows. The service-role key is never used. Without a token the endpoint answers `401` with
`WWW-Authenticate: Bearer resource_metadata="https://…/.well-known/oauth-protected-resource"`; that document names
Supabase Auth (`<project>/auth/v1`) as the authorization server.

**Status:** the endpoint, the 401 challenge and the protected-resource metadata are built. The browser sign-in
(OAuth 2.1 authorization server) is Supabase's own OAuth server; it must be enabled in the Supabase dashboard
(Authentication → OAuth Server) with a consent page before claude.ai can complete sign-in. Until then the
endpoint can be tested with a user access token.

## Adding it in Claude
Customize → Connectors → Add custom connector → URL above → sign in when the browser opens.

## Tools
Money is dollars in arguments and results, cents in the database. Bad input returns a tool result with
`isError: true` and a plain message.

| Tool | Example arguments |
|---|---|
| `search_cards` | `{"query":"Caleb Williams","status":"in_stock","limit":10}` (also `set`, `has_epid`, `graded`) |
| `get_card` | `{"card_id":"<uuid>"}` → card, sales, listings |
| `add_card` | `{"year":2026,"brand":"Topps","set_name":"Flagship","card_number":"151","player_names":"Fernando Mendoza","serial_to":150,"estimate":160}` |
| `update_card` | `{"card_id":"<uuid>","list_price":199}` (only the given fields change) |
| `set_status` | `{"card_ids":["<uuid>","<uuid>"],"status":"listed"}` |
| `record_sale` | `{"card_id":"<uuid>","channel":"ebay","price":175,"fees":23,"shipping":1,"sold_at":"2026-11-28"}` → also marks the card Sold, returns profit |
| `inventory_summary` | `{}` → counts and values by status and set, profit year-to-date |

Value in summaries = Price (`comp`), else Est. price (`estimate`).

## Limits
- A JSON-RPC batch holds at most 20 messages. A bigger one is refused whole with `-32600` (it is never cut to 20, which
  would leave a client waiting for replies that never come).
- The request body is capped at 256 KB (`413`), and each signed-in user gets 120 requests a minute (`429`, `Retry-After: 60`;
  per server instance).
- `inventory_summary` reads one row per (status, set) from the `card_rollup` view (migration 0013); before that migration
  is applied it pages the cards instead, capped at 10,000, and says so when the totals are partial. "Year to date" starts on
  1 January in `OWNER_TIMEZONE` (default Europe/Berlin), not UTC.
- `update_card` refuses a `grade` when the card has no grader (like `add_card`). `unverified:false` clears the unverified flag.
- `record_sale` on a card that another call just sold loses cleanly: its own sale row is removed and it answers "already recorded as sold".

