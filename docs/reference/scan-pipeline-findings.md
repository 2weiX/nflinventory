# The scan-6 photo pipeline: process and findings (reference)

Captured 2026-11-30 from Dennis's manual scan-6 sessions run through Claude cowork.
This is the ground-truth workflow that S15c/S15d encode; the cowork's own summary, lightly
formatted, verbatim on all technical content. Source of record on the Mac side:
`claude/card-scan-photo-pipeline.md`.

## The input

Flatbed scans, 6 cards per sheet, in rigid toploaders, laid 2 columns × 3 rows, landscape
(long side horizontal). Sheets arrive in front/back pairs.

Three things vary and all three have caused errors:

- Which sheet of a pair is the fronts. Most pairs are fronts-first, but 14+15, 16+17, 18+19,
  20+21 are backs-first. Look, don't assume.
- The layout isn't always 2×3. Sheet 22 is 3 left + 2 right. Sheet 24 is 2 left + 1 right,
  with the right item spanning both left rows. Sheets 20, 21, 28, 29 are single cards.
  4+5 is a two-panel booklet plus one card.
- The folder grows while you work. Sheets 18–29 landed mid-run and got missed on the first
  pass. Re-list the folder before calling a batch done — it's one call.

## Stage 1 — count before cutting

Render a preview and count the cards. Every catastrophic crop run traces back to assuming a
grid instead of measuring one.

## Stage 2 — cropping

The root cause of every failure: the toploaders touch. On sheet 8 the real row pitch is
~1780 px where an even-thirds grid assumes ~2030. That 250 px error compounds down the sheet
and slices the lower rows — exactly where the Inception name plate and serial sit. No amount
of padding fixes a box on the wrong grid.

What works (cut13.py, and cut15.py for irregular sheets):

1. Loose foreground mask — local background division (g/bg < 0.992) or saturation > 10.
   Catches pale backs on white paper, which global thresholding never did.
2. Project onto each axis, find runs where coverage drops below 0.80 — the real gaps.
3. For each expected boundary, consider gaps within ±22% of a cell and take the deepest, not
   the nearest. A shallow dip inside a card's design often sits closer to the expected line
   than the true gap; depth disambiguates.
4. Crop the band plus 4% leeway, rotate to portrait. pad=0.075 where holders are very tight.

cut15.py adds per-sheet column cuts and a per-column list of row bands, because staggered
sheets have no shared row boundary. Within each band it snaps to the card, guarded by a hard
physical size check: at this scan resolution a real card is 2120–2700 px long side, 1520–1940
px short side. Anything outside that is a bad refine and falls back to the band. That check is
what caught #170 Stribling being cropped to a sub-region of its own card — the refinement had
locked onto a text block.

Make the fallback band bigger than a card. A band under ~1900 px clips whatever it holds.
Overlapping bands are fine; a sliver of a neighbour is cosmetic, a clipped card isn't.

## Stage 3 — orientation

Three separate problems, none of them guessable:

- Landscape backs. Midnight and Inception print backs portrait; Flagship, Chrome and Heritage
  print them landscape. Those come out sideways.
- Direction. Front and back of the same card take opposite rotations, because the card flips
  left-to-right between scans. Use that as a consistency check, never as a prediction — the
  starting orientation still has to be read off the image.
- 180° errors. Sheets 26, 28 and 29 were upside down. Nothing distinguishes 180° from correct
  except looking.

Vertical name plates are a design choice, not a rotation signal — T-7 and RRS-EA are portrait
on both sides despite them.

## Stage 4 — identifying and pairing

Backs sit in the same grid positions as the fronts, not mirrored. True on every pair so far —
but confirm by reading the card number printed on each back. That is the only reliable way to
bind an image to a draft. Sheet 12's fronts alone left 4 of 6 ambiguous; the backs resolved all
6 instantly.

Never read a serial off a contact sheet. Two have been misread that way, including #88 Dusk.
Zoom the single-card crop.

## Stage 5 — naming and delivery

`<SKU>_1_front.jpg` / `_2_back.jpg`; the booklet uses `_1_inside` / `_2_outside`. Suffix where
two drafts share a SKU — two #96 Bostons, two RA-CK Klubniks, two #88 Bowers. This is also why
a SKU-text audit reports false misses; audit by draft ID.

The Chrome extension reads `uploads/` only — not `outputs/`, not the connected Desktop folder.
The desktop app's folder grant doesn't reach the extension.

## Verification

Automated clip detection doesn't work. Testing the crop's outer band for ink flags 59 of 76
good crops, because a correctly cropped full-bleed card legitimately has dark pixels at its
border. There is no cheap signal separating "dark edge, correct" from "cut off". Render contact
sheets and look at them — that is the check.

Always re-audit after a bulk run. On the 38-card pass, #53 reported 2/25 clicked and came back
with no photo; the save silently didn't take. One in 38 is enough to make the audit non-optional.

## Approaches that failed — don't retry

Fixed-size box on an even-thirds grid; free size search (locks onto inner design frames);
pinned size without a correct grid; centroid/blob/watershed positioning (holders merge under
any global threshold on some sheets and vanish on others); searching both rectangle
orientations (orientation comes from the region, never the search). tighten() exists but is
disabled — trimming inside the band flipped the rotate-to-portrait decision.

## The one fix worth more than all of the above

Ask for a few millimetres of gap between the holders. Every technique on this page exists
because they touch. Space at scan time removes the entire class of error at source.
