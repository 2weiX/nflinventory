# The card-scan pipeline (S15) — algorithm reference

Status: v0.3.3 app / harness mode auto. This document describes what actually
runs today, layer by layer, in processing order. Two repos:

- **Harness** (`~/harness/nfl-mcp/`): the MCP tools `scan_sheet` and `verify_pair`,
  served on loopback port 8744, reachable through the Tailscale funnel at
  `https://dennis.taila812b8.ts.net/nfl/mcp` (bearer token).
- **App** (`~/nflinventory/`): the /scan review page, the API seam
  (`lib/scanHandler.ts`), deployed on Vercel.

The owner drops phone photos of trading-card sheets (six cards per photo is
typical). Fronts and backs are photographed separately, in the same position.

## Layer 1 — Upload and shrink (app)

1. The owner drops any number of image files on /scan. Three photos scan in
   parallel; a progress counter runs.
2. The browser shrinks every photo to a 1600 px long edge JPEG before upload,
   so the 5 MB API cap is never hit regardless of the original.
3. Each photo POSTs to `/api/scan` with `sheet: true`, which forwards to the
   harness `scan_sheet` tool. No mode is pinned — the harness default is `auto`.

## Layer 2 — Count and locate (harness, Jev via OpenRouter Decisions API)

Model: `typesafe/jev-1.14` (owner-approved; ~$0.0002-0.0003 per request, ~1 s).

One Decisions request per photo asks, together:

- `card_count` (choice, 1-9 or "more")
- `photo_side` (noul): are these backs (bio, stats, fine print) or fronts
  (card art, player photo)?
- `orientation` (choice): upright / sideways-clockwise / sideways-counter-
  clockwise / upside-down — the whole photo's orientation prior
- per card n: `card_n` (noul, present?) and `card_n_box` (box, padded 5%)

This is the owner's pipeline order, implemented literally: count → side →
rotation → crop → read.

Fallback: no OpenRouter key, or a Jev failure → the whole-photo read (one
model call for all cards). The failure is stated in the reply's note.

## Layer 3 — Crop (harness, OpenCV)

1. Each box becomes a crop with padding (7% — the locator's boxes run tight
   on backs).
2. Cards the locator missed are backfilled from the positional grid
   (2 columns default); the note reports how many regions came back
   unreliable ("the grid was used for them").
3. **Content dedupe**: every crop gets a dHash (8x9 grayscale difference
   hash). A crop whose hash is within 5 bits of an earlier one is a double
   crop of the same card — it is dropped and the note says so. The dedupe
   degrades gracefully (skips) if the image library is unavailable. Double
   crops are NEVER judged by read text: the weak front reads hallucinate,
   pixel content does not.

## Layer 4 — The rotation gate (harness, Jev)

1. One Decisions request covers every crop and asks each card's orientation
   individually.
2. **Aspect-ratio guard**: an upright portrait card crops to a portrait image;
   a sideways portrait card would be landscape. So:
   - a landscape crop may be rotated per the gate's answer (cw/ccw/180)
   - a portrait crop ignores "sideways" answers (geometrically impossible)
   - "upside-down" is honoured on any shape
   Rationale: the gate once answered "sideways" for six upright cards and the
   rotations scrambled every read. The shape is ground truth; Jev only picks
   the direction.
3. The note reports how many cards the gate turned upright.

## Layer 5 — Read (harness, Claude CLI)

1. The crops are read in parallel by `claude -p` calls
   (`claude-sonnet-5-5`), four workers, each with a PATH-scoped Read tool over
   the temp dir only. The prompt states which face the photo shows
   (front/back from layer 2).
2. Field rules baked into the prompt:
   - `parallel` holds the finish name only ("Lava Refractor"), never a fraction
   - `color` is the plain colour ("teal")
   - `insert_name` is the family ("Ball of Duty")
   - patch/autograph: a photo of a printed signature graphic is NOT one;
     unsure means false
   - a misfiled serial fraction (/225) is lifted into `serial_to`
   - `year` and `card_number` live on the back
3. A bad answer is retried once with a reminder; timeouts are never retried.
4. The reply carries one candidate per card plus its crop image
   (base64), and the note reports crop coverage ("crops 6/6").

## Layer 6 — Pairing (app, /scan page stage 2)

**Position is the contract.** The owner photographs fronts and backs in the
same position; pairing is positional one-to-one:

1. Every photo's rows are built once (the crop from the harness, or a
   client-side crop fallback), and enter the review list.
2. Every two photos in a drop pair one-to-one **by position**: front photo
   row k with back photo row k. The front photo builds the row; the back
   photo fills it. (Which photo is "front" is decided by the cards' side
   field, majority vote per photo.)
3. There are no votes, thresholds or name checks that can BLOCK a pair.
   Names are only reported: "the names agree on 4, differ on 2 — differing
   pairs are worth a look".
4. If the counts differ (a dropped duplicate crop, a failed read), the extra
   rows stay single and the message says how many had no partner.
5. Field merge: `mergeBackAuthority` (lib/pairMerge.ts) — the back is authoritative for player/year/set/number; conflicts surface as read_mismatch flags
   (year, card number, serial). Plus one confidence rule: a front player name
   read below 0.7 confidence loses to a solid back player name, because the
   backs read at 85-98% and the fronts hallucinate at 50-60%.
6. A single photo (no partner yet) stays as rows with a hint that the other
   side pairs by position when dropped.

## Layer 7 — Review and save (app)

1. Each row shows the front and back crops side by side with pre-filled
   fields; the owner confirms ("Looks right") or edits.
2. Checklist lookup: set + player pointing at exactly one checklist card
   fills the card number when the back read failed (two or more matches stay
   empty — never a guess).
3. Confirmed cards save through the normal add-card path; photos are stored
   on the harness (`card-photos/<user>/<card>/`) for the later eBay draft.

## The gate philosophy

Every intermediate result is judged before it advances, and a wrong judgment
costs one cheap Jev call, not a wrong row:

- count and boxes → crops (a bad box is padded, a missing one backfilled)
- crop images → double-crop detection (content, not text)
- crop orientation → the rotation gate with the aspect guard
- two crops → `verify_pair` ("are these one card?", read-only harness tool,
  available for the app's leftover pairing)
- reads → never trusted for deletion or blocking, only for information;
  confidence decides which side's field wins

## Known weaknesses (honest)

- Front reads are the unstable layer: dark glossy art at 50-60% confidence
  hallucinates player names run-to-run. The backs read reliably and carry
  the merged row. Names never delete or block anything.
- The locator's boxes are imprecise on glare-heavy backs; the 7% padding and
  the grid backfill absorb most of it.
- 3x3 and other non-2-column sheets still get grid-guessed when Jev misses.

## Test and audit posture

- Harness: 27 tests (`~/harness/nfl-mcp/test_nfl_mcp.py`)
- App: 113 tests
- Overnight audit rounds (Fable + Kimi on independent rails) read the whole
  stack; findings are triaged against executed reproductions, not code reads.
