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
