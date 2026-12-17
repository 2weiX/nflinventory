---
name: card-scan-splitter
description: Split flatbed scans that show several trading cards (fronts on one scan, backs on the next scan) into one cropped, deskewed, upright front image and back image for each card, and match each front to its back. Use for card scan dumps, eBay listing photos from scans, or when you implement this pipeline in an app.
---

# Card scan splitter

This skill is a specification and a tested reference program. Use the program directly, or
port the algorithm to the language of the app. The algorithm section is complete: you can
implement it without the Python code.

## Quick start

```bash
pip install opencv-python-headless numpy scipy pillow pytesseract   # and the tesseract binary
python3 scripts/split_cards.py <scan_folder> <output_folder> [--dpi 600] [--jobs 2]
```

Output:

- `<pair>_<n>_front.jpg` and `<pair>_<n>_back.jpg`: upright, deskewed, cropped to the card edge.
- `manifest.json`: for each card, the source scans, the box in each scan, the rotation, the
  OCR text of the back, and a list of `flags`.
- `review/<pair>.jpg`: contact sheet, each front above its back, flags in red.

Always show the contact sheets (or the flagged cards) to the user. Do not tell the user that
the result is correct before a person or a vision model has looked at the flagged cards.

Files: `scripts/geometry.py` (find and crop cards), `scripts/split_cards.py` (a folder of
scans: pair, match, orient, write), `scripts/split_pair.py` (ONE pair of sheets, JSON result:
the entry point for a service), `tests/` (expected result and compare program).

For one pair of sheets:

```bash
python3 scripts/split_pair.py <scan_a> <scan_b> --out <folder> [--dpi <dpi_a> [<dpi_b>]]
```

A resized copy has no DPI in its header: then `--dpi` is required, one value for each file
(scanner DPI x resize factor of that file). With no DPI the status is `dpi_unknown`.

## Input assumptions

- Flatbed scans, 300 dpi or more (600 dpi tested). 1 to 9 cards on each scan.
- Cards are approximately parallel to the scan borders (maximum 8 degrees of skew). Each card
  can lie in portrait or in landscape position.
- Cards can be bare or in penny sleeves, toploaders or magnetic holders. Holders can touch.
- The user scans the fronts, turns each card in its position, and scans the backs. Thus a
  front scan and its back scan are neighbours in file order. The order (front first or back
  first) is NOT fixed.
- Card size is known: default 2.5 x 3.5 in. Other sizes: add them to `sizes_in`.

## Algorithm

Units: `dpi` = pixels per inch of the scan. All physical tolerances are in inches, thus the
method does not depend on the resolution.

### Step 1. Read the scans

1. Sort the files in natural order (`ebay 2` before `ebay 10`).
2. Get the DPI from the file metadata. Reject values below 150 (some exports write 72).
   For a file without a valid value, use the most common DPI of the batch. If no file has a
   value, try 600, 300, 1200, 400 and keep the value where the found cards cover the largest
   part of the scan.

### Step 2. Find the cards: known-size rectangle fit

Do not segment by background colour. It fails: holders touch each other, the plastic is not
white, and white card borders look like the background. Do not use contours of the holders:
you must crop the card, not the holder.

Use this instead. A card is a rectangle of known size. Search for positions where all four
sides of such a rectangle lie on straight edges.

1. Downscale the scan to 100 dpi. Add 0.6 in of padding (replicate the border). Keep a mask of
   the pixels that are in the original scan.
2. For each angle from -8 to +8 degrees (step 1) rotate the image. For each card size, in
   portrait and in landscape, compute a score map. The value at (x, y) is the quality of a
   rectangle with its top left corner at (x, y):
   - Gradients: Gaussian blur (sigma 1), Sobel, per colour channel, SIGNED.
   - Side strength: divide each side into 4 segments (ignore 6 % at each end: rounded
     corners). For each segment take |sum of the signed gradient across the side| / length,
     maximum of the 3 channels. Texture cancels in a signed sum. A real edge adds up.
     Use running sums (integral images) so that all positions are computed at once.
   - Compress the strength: `soft(s) = 10 * s / (s + 2)`. A faint but straight edge (white
     card in a clear holder) must count almost as much as a strong edge.
   - A side that is outside the scan (in the padding) gets the neutral value 5. A rectangle
     with 2 or more sides outside the scan is rejected.
   - `base = 0.65 * mean(4 sides) + 0.35 * min(4 sides)`.
   - Ring penalty: measure the image texture PARALLEL to each side in a line 0.04 in outside
     the side (mean |gradient along the side|, padding counts as zero).
     `penalty = 3 * sum(max(0, ring - 1.0))`. Outside a card there is only plain plastic or
     background. Lines of a holder are parallel to the side and do not count.
   - `score = base - penalty`.
3. Candidates: local maxima (15 x 15 window). Pass 1: `score > 5.0`. Pass 2: `base > 7.0`
   (no penalty; this finds the halves of an open booklet card, which have printed card area
   directly outside one side).
4. Greedy non-maximum suppression, pass 1 before pass 2, best score first: reject a candidate
   that overlaps an accepted one by more than 15 % of the card area. Reject a candidate whose
   interior is blank (grey standard deviation below 6).
5. The number of accepted rectangles is the number of cards. Set `cut_off` if a rectangle is
   nearer than 0.03 in to the scan border.

### Step 3. Refine each card at 300 dpi

The coarse fit can be moved along one axis by up to 0.3 in when one true side is faint and a
design line or a neighbour edge is stronger. Refine each card:

1. For angle offsets -0.6 to +0.6 degrees (step 0.2): cut the card region (margin 0.48 in),
   rotated so that the card is axis-aligned.
2. Edge profile for vertical sides: for each column, `soft(|sum of signed x-gradient over the
   card rows|)`. The same for rows.
3. Find a side pair: positions (a, b) with `b - a = card size +- 1.5 %` and `a` in the search
   range, with the maximum `profile[a] + profile[b] + corner terms`.
4. Corner rule (corner terms): the two sides ACROSS the pair must exist in the 0.03 to 0.13 in
   segment inside each corner and must stop in the same segment outside the corner.
   For the low side: `+0.5 * (strength inside - strength outside)` for each of the 2 crossing
   sides. For the high side the same, mirrored. This rule removes the moved boxes.
5. Sequence: top/bottom pair with a narrow range (0.06 in) and no corner terms; then 2 times:
   left/right pair (range 0.40 in, corner terms from the top/bottom lines), top/bottom pair
   (range 0.40 in, corner terms from the left/right lines).
6. Keep the angle offset with the highest total. The result is centre, width, height, angle.

7. Several starts. The alternating search of step 5 can stop at a wrong position when the
   coarse box is 0.15 in or more off. Do steps 1 to 6 also from 4 other starts (the coarse
   box moved by 0.17 in to the left, right, top, bottom). Take an other start only if its fit
   is 3.0 or more better and its result is within 0.25 in of the coarse box. Do not take the
   best fit without these 2 limits: in the tests a gain of 1.9 at 0.56 in was a wrong box.
8. Fit check. `fit` = the highest total of step 5 (correct boxes in the tests: 46.7 or more;
   median 60). If `fit` is below 45, the coarse position was possibly more than 0.4 in off.
   Start the refinement again from 24 positions (moved by 0.35 and 0.7 in along each axis),
   and keep the best fit that does not overlap an other card. Flag the card
   `box_moved_by_retry`. If the fit stays below 45, flag it `low_fit`.

### Step 4. Merge booklet cards

Two refined rectangles are one open booklet card if: angle difference below 0.65 degrees,
sideways offset below 0.05 in, gap below 0.40 in, and the long sides CONTINUE through the gap
(edge strength above 2 grey levels per pixel on the two side lines in the gap). Two cards in
holders fail the last test: there is only clear plastic on those lines.

### Step 5. Crop

Rotate about the card centre by the refined angle and cut `width x height` plus 0.01 in of
margin. Use full resolution and cubic interpolation. The crop is deskewed but still in scan
orientation (not upright).

### Step 6. Read text (OCR)

For each crop: greyscale, 200 dpi, Tesseract `--psm 11`, in the 4 rotations (0, 90, 180, 270
degrees counter-clockwise). Keep words with 3 or more letters and confidence 60 or more.
Store the words and the letter count for each rotation.

### Step 7. Pair the scans and find front and back

Go through the scans in order. Scan i and scan i+1 are a pair if they have the same number of
cards and the layouts agree (mean distance of matched card centres below 0.75 in; centres
are relative to the centre of all cards). If not, scan i is unpaired: report it.

In a pair, the scan with more text is the back (median over the cards of the best letter
count). Do not use the file order for this.

### Step 8. Match each front to its back

1. Test 3 layout relations: `same` (each card turned in its position), `mirror_lr` and
   `mirror_tb` (the full sheet turned). For each relation, match card centres one-to-one
   (Hungarian method).
2. Identifying words of a back = words with 4 or more letters that are on only one back of
   the scan (player names). Text evidence of a relation = number of identifying words that
   are also on the matched front (any rotation).
3. Use the relation with the most text evidence. If equal, use the smallest distance, with a
   small preference for `same`.
4. Flags: `pairing_by_position_only` (no text evidence in the pair),
   `text_points_to_other_back` (a front shares 2 or more identifying words with a different
   back).

### Step 9. Make each image upright

`k` = number of 90 degree counter-clockwise turns that make the crop upright.

1. Back: `kb` = rotation with the most letters. Sure if 25 letters or more and 2 times the
   second-best rotation.
2. Front, try 1: `score(k) = 3 * letters of words that are also on the back + all letters`.
   Sure if the best rotation has a word of the back (or 8 letters) and 2 times the
   second-best score. The match with the back is the important part: fronts have little text.
3. Front, try 2 (only if not sure): OCR at 300 dpi on 3 variants (grey, CLAHE, minimum of the
   colour channels), 4 rotations. A word counts with its full length only if it is on the
   back or in a list of usual card words (TOPPS, CHROME, AUTOGRAPH, ROOKIE, position names...).
   Other words of 4 or more letters count half. Sure if score 4 or more and 2 times the
   second best.
4. Front, flip rule (only if still not sure): a person turns all cards the same way. Thus
   `r = (kf + kb) mod 4` is constant for cards with the same design layout (r = 0: turned
   like a book page; r = 2: turned top over bottom; odd: front and back have different
   directions, for example portrait front with landscape back). Learn r from the sure cards,
   separately for portrait backs and landscape backs: first in the same pair, then in the
   full batch, then default 0. Set `kf = (r - kb) mod 4` and flag the card
   (`front_orientation_flip_rule`, `..._flip_rule_batch` or `..._guess`).
5. Rotate each crop by its `k` and write the files.

Portrait or landscape is a result of this step, not an input: a front and its back can have
different directions.

## Flags and what to do

| Flag | Meaning | Action |
|---|---|---|
| `card_touches_scan_border` | Part of the card is possibly outside the scan | Tell the user to scan again |
| `front_orientation_flip_rule`, `..._batch`, `..._guess` | No readable text on the front | Look at the image; turn by 90 or 180 degrees if necessary |
| `back_orientation_not_sure` | Little text on the back | Look at the image |
| `pairing_by_position_only` | No text confirms the front/back match in this pair | Compare front and back |
| `text_points_to_other_back` | Text of the front agrees with a different back | Compare front and back |
| `booklet` | Two halves were merged into one card | Make sure it is one card |
| `weak_edges` | Low fit score | Look at the crop borders |
| `box_moved_by_retry` | The first position had a low fit; a second search found a better one | Look at the crop borders |
| `low_fit` | No position with a good fit was found | Look at the crop; crop by hand if necessary |

For an app: show flagged cards in a review screen with "turn 90 degrees" and "swap back"
buttons. If a vision model is available, send it only the flagged cards (question: "Is this
card upright? Do this front and this back show the same card?"). This is the correct
fallback for fronts where text does not give the answer.

## Test result

Sample set: 34 scans at 600 dpi = 17 pairs, 86 cards (1, 2, 3, 5 and 6 cards on a scan; bare
cards, penny sleeves, toploaders, one magnetic holder, one booklet card; white and grey
scanner background; 4 pairs with the back scan first; one file with wrong DPI metadata).
Checked by eye on the contact sheets:

- Card count: correct on 34 of 34 scans.
- Scan pairs and front/back decision: 17 of 17.
- Front-to-back match: 86 of 86.
- Crop: 172 of 172 images show the full card and no adjacent card. 2 cards are cut by the
  scan border itself and have the flag.
- Upright rotation: 171 of 172. The one error is a front with text in two directions (acetate
  relic card); it has no flag.
- 4 cards have a flag.

Run time: approximately 15 s for each scan on 1 core (most of it is the coarse search).

## Worker processes

`split_cards.py` and `split_pair.py` start their worker processes with `spawn`
(`multiprocessing.get_context('spawn')`), not with `fork`. An OpenCV build that uses OpenMP
hangs in a forked worker. The results are identical with the two start methods (tested on
the 34 sample scans: same manifest, 172 byte-identical images).

## Regression test

`tests/golden_manifest.json` is the expected result for the 34 sample scans. After each change:

```bash
python3 scripts/split_cards.py <sample_scans> /tmp/out --jobs 2
python3 tests/compare_manifest.py tests/golden_manifest.json /tmp/out/manifest.json
```

The last line must be `PASS`. The unchanged program gives 1 rotation difference (the acetate
relic card; the expected file has the correct value). Each rotation difference is printed
with "FLAGGED for review" or "NOT flagged". The expected file holds rotations that a person
checked: regenerate it only on a machine whose output was checked by eye. On an other
machine, fronts with little text can get an other rotation (pixel values differ a little
between OpenCV builds, and Tesseract then reads other words). Use `--scale S` if the new run used
images that are S times the size of the 600 dpi scans.

## Known limits

- A front with text in two directions, or with text that runs across the picture, can get a
  wrong rotation without a flag. Only a vision model or the user can find this.
- Skew above 8 degrees is not found. Increase the angle range (cost: time).
- Cards of an unknown size are not found. Add the size to `sizes_in` in `detect_cards`.
- A card that is cut off by the scan border is cropped at the border and flagged.
- Two bare cards that touch along a full side, exactly aligned, can be merged as a booklet.
- Graded slabs: use the slab size as card size (not tested).

## Port to an app

Keep these parts exactly: signed gradient sums, `soft()`, the ring penalty, the corner rule,
the size tolerance, the flip rule. They are the reasons why the method works on holders.
You can change freely: the OCR engine, the image library, file names, parallelism. For speed:
do the coarse search at 75 dpi or on a GPU, and cache the per-scan result (the reference
program writes `_tmp/scans.json`).
