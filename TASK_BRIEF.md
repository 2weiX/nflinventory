# Overnight brief 2026-12-14: features A and B, scan reliability, open issues

The owner's order: implement, test, and counter-test everything below. About 12
hours. Do not interrupt the owner. Do not stop until each item is built, tested,
and independently reviewed.

## The owner's rulings (decided 2026-12-13, do not re-litigate)

1. Feature A - sales import: cards eBay says were sold that are NOT in the
   inventory are CREATED as new card rows, marked sold, so the history is
   complete. Backfill: everything eBay still has, no date limit.
2. Feature B - lots: the owner selects several cards (e.g. 7) and clicks
   "list as a lot". One eBay listing with a fitting headline and description.
   When the lot sells, ALL member cards are marked sold. While the lot is live
   the member cards are marked in_lot and cannot be listed individually.
3. The eBay MCP already has the full-parity generic tools (ebay_api,
   ebay_trading_api) plus draft_from_card / publish_offer. Build on them.
4. Money is dollars in tool arguments, cents in the database columns.

## Feature A: eBay sales import (claim C011)

Data source: the Trading API `GetMyeBaySelling` with `SoldList` (and
`OrderArray`/`GetOrders` if SoldList pages are insufficient). The call rides the
EXISTING user token via the IAF header - `~/ebay-mcp/ebay_mcp.py::_trading`
proves the transport (GetMyeBaySelling Ack=Success live 2026-12-13). NO new
OAuth scope is needed; do not touch the grant.

New MCP tools in `~/ebay-mcp/ebay_mcp.py`:
- `ebay_sold(seller, page?)` - the sold list: item id, title, SKU, sale price,
  currency, sold date, quantity, buyer note none. Returns structured JSON.
- `ebay_import_sales(seller, dry_run?)` - for each sold item: match a card by
  SKU `nfl-<cardid-prefix>` (the draft_card convention) first; else by title
  parse (year/brand/set/player/number); else UNMATCHED. Matched: update the
  card to status sold with sale price + date (the sales table row, source
  'ebay-import'). Unmatched: CREATE a new card row (status sold, the fields
  parsed from the title, cost null, value = sale price) + the sale row.
  Uncertain title matches (score below a threshold) go to a review list in the
  reply - NEVER guess a match. Idempotent: a re-import must not duplicate rows
  (key on the eBay item id; store it on the card or the sale row).

App side (`~/nflinventory`):
- A "Sync eBay sales" action on the Sales page (or the eBay page) that calls
  the MCP through the harness URL the app already uses for scans
  (HARNESS_SCAN_URL pattern). Show the imported/updated/created/review counts.
- The card detail shows the sale date and price for sold cards.

## Feature B: lots (claim C012)

Schema: migration `0011_lots.sql` - table `lots` (id uuid, user_id, title,
description, price_cents int, status text check in ('draft','listed','sold'),
ebay_offer_id text, ebay_item_id text, created_at, sold_at); table
`lot_cards` (lot_id, card_id, unique). A card in an active lot gets
`lot_id` set; the card's own status stays but the listing UI must refuse to
create an individual draft for a card with an active lot (status listed).
When the lot is marked sold, every member card gets status sold + a sale row
(price per card = the lot price divided by member count unless overridden).

MCP tools (`~/harness/nfl-mcp/draft_card.py` grows):
- `ebay_draft_lot(card_ids[], price, seller)` - reads all cards, builds ONE
  inventory item (title "Lot of N: <player1>, <player2>... - <set>", the
  description listing each card with its number and parallel) and ONE
  unpublished offer. Reuse draft_from_card's condition logic (a mixed lot
  grades differently - use the UNGRADED condition unless ALL members are graded
  by the same grader).
- `ebay_publish_lot(lot_id)` - publishes; sets the lot status listed.
- `ebay_mark_lot_sold(lot_id, price?)` - or the sold-import of feature A
  recognizes a lot's SKU and marks the lot AND its cards sold.

App side: on the inventory page, multi-select cards (checkboxes), a
"List as a lot" button: asks for the price, calls the MCP draft_lot, shows the
result. The lot lives on its own small page (list of lots, status, publish
button, mark-sold button). Tests for the pure logic: lot title building, the
all-graded condition rule, the sold cascade, the individual-listing refusal.

## Scan reliability (claim C013)

At 22:50 on 2026-12-13 every crop of a 2-photo scan failed with "the model did
not return a readable answer for that card" - the CLI reader failed wholesale
and the page showed the generic message 12 times with no cause. The harness
path was verified healthy at 23:05 (a synthetic card read fine), so the cause
was transient and INVISIBLE. Fix in `~/harness/nfl-mcp/scan_sheet.py` +
`~/nflinventory/lib/scanHandler.ts`:
- Capture the CLI reader's stderr/exit per crop; when a crop fails, attach the
  first 200 chars of the cause to the card row the app shows ("reader failed:
  <cause>").
- Retry once per crop on a CLI failure (not on a content refusal) with a small
  backoff; a retry is logged, not silent.
- A whole-batch failure (all crops of a photo dead) gets a distinct app message
  naming the shared cause and the retry count.
- Write one diagnostics line per scan to `~/harness/nfl-mcp/scan_diag.log`:
  time, photo, crops, failures, causes.

## The open-issue batch (claim C014) + housekeeping (claim C015)

GitHub issues to close with real fixes (verify each by the API after):
#36 condition validation (docs/condition-validation.md records what is already
verified - the publish-time residual remains until the first real publish),
#44 eBay draft minors (published-offer guard, dead-draft cleanup), #38
checklist_cache population (S17), #37 value history from MCP updates, #42 the
scan_card MCP tool, #43/#45/#46/#48/#40 audit minors (read each issue body and
fix what it names). Housekeeping: commit the 4 untracked discussion/rounds
logs (they are run markers, fine to commit), rewrite the stale HANDOFF.md
round-2/3 entries (the fixes ARE in main), delete the merged local branches
fix/round2 fix/round3 story/*, keep remotes.

## Sequencing and rules (BINDING)

- The discussion loop owns the main working tree while its circles run (the
  crontab slots 01:40/04:50/05:20 keep going). Build waves run in their OWN
  git worktrees (`git worktree add`), one wave at a time, SERIAL.
- Every wave: builder (Claude Code CLI, the Opus seat for credential steps) ->
  review (a second independent model: GLM flash checker via delegate, or
  gpt6_check.py; never the same vendor as the builder) -> the orchestrator
  runs the test suite itself -> merge on pass -> commit + push -> BUILD_LOG.md
  entry. Two review rounds minimum per feature; findings from round 1 get
  verified-fixed and re-checked in round 2.
- Cost rails: the builder and the adjudicator ride the Claude subscription;
  checkers on GLM flash (~$0.02/round) or gpt-6-luna; kimi only on the numes
  free rail; NEVER kimi via OpenRouter. Probe the CLI seat first (one tiny
  claude -p run) - an expired OAuth session killed rounds before.
- Secrets: never in a task string, never in chat, never in a commit. The env
  file is the only store. The MCP token lives in env.
- The eBay account is live. Creating drafts is allowed (unpublished, honest
  objects); PUBLISHING anything real needs the owner's later go - build and
  test with unpublished drafts only, delete every test object after (the
  DELETE pattern in ebay_mcp's git history shows the cleanup calls).
- The scan service (nfl-mcp, port 8744) and the eBay MCP (8748) are live
  services: after code changes, restart the systemd unit and verify health
  before declaring done. Run the acceptance tests in the interpreter the
  service actually uses (`~/collectingcards/.venv/bin/python` for nfl-mcp).
- The app deploys on push to main (Vercel). Verify deploys with a chunk
  sentinel, never with a version-only check.
- Append every wave's start/exit to `/home/dennis/harness/overnight-state.log`.
  On a quota death or two consecutive failed waves: stop gracefully, leave the
  work committed on its branch, say so in the state log.

## The morning report

By 12:00 the state log plus a final summary: what shipped (files, tests,
reviews), what is blocked and why, what needs the owner's go. The digest cron
delivers the discussion-loop line automatically; the build waves report in the
state log the owner reads first.
