# Card scan: how the working run does it, and how the harness replicates it

Written 2026-12-17 by the Claude session that runs the `card-scan-splitter` skill for the
owner (the "Cowork job"). Audience: the agent that builds the harness side of S15.

**The one instruction:** do not re-implement the method. Run the reference program
`references/card-scan-splitter/scripts/split_pair.py` unchanged, once for each pair of
sheets, and use its JSON result. No model runs before it, and no model changes its result.

## 1. Why the Cowork job works and the app does not (app v0.5.19)

The Cowork job has no special ability. It runs one Python program on the two files and then
looks at a contact sheet. The differences are in the procedure:

| Topic | Cowork job | App + harness today | Effect in the app |
|---|---|---|---|
| DPI | Read from the file, or estimated | A manual field on /scan, default 600, minimum 150 (`app/scan/page.tsx`) | A file that is not 600 dpi gives no cards. The reply then has no boxes and the page uses the model path |
| Who finds, crops, pairs, turns | One program, one call, the two sheets together | 3 calls (`scan_sheet` geometry, `pair_sheets`, `read_pair`) plus a second path (`lib/pilePairing.ts`) where the model does it | Two paths. The model path is the one that fails (the commits of 16 and 17 Dec all repair it) |
| Pair of sheets | Checked: count, layout, shared words | Sheets pair in drop order, 1 with 2, 3 with 4 | Two sheets that do not show the same cards are merged |
| No shared words | All cards get the flag `pairing_by_position_only` | Shown as a row note; the merge continues | Wrong front/back rows in the review |
| Rotation | For each card: OCR of the back, words of the back on the front, flip rule | Model path: the first card's turn is applied to the full photo | Wrong on a sheet with mixed directions |
| Crop check | A fit value for each box; retry from other start positions when it is low | The harness copy of the skill is the version of 11 Dec, without this | Two crop errors that the skill now corrects can occur there without a flag |
| Check of the result | A person or a vision model looks at the contact sheet | None before the review rows | Errors arrive as rows |

Evidence for the first row: the owner's test files of 16 Dec (`ebay.jpeg`, `ebay 1.jpeg`,
948 x 826 px) are 100 dpi. With `--dpi 100` the reference program crops, pairs and turns all
6 cards correctly. With the app's default of 600 a card would be 1500 x 2100 px, larger than
the image. What the harness does when geometry finds no card was not read (its code is not
in this repository); the page code shows that a reply without `box` goes to the model path.

Evidence for the third row: on 17 Dec the folder held `ebay.jpeg` (16 Dec, 6 fronts: Hunter
Henry, Kayshon Boutte, Caleb Lomu, 3 x Fernando Mendoza) and `ebay 1.jpeg` (13 Dec, 6 backs:
Jalen Carter, 2 x Dont'e Thornton Jr., CeeDee Lamb, Patrick Mahomes, Garrett Nussmeier). The
scanner starts again at `ebay.jpeg` in each session, so a new file replaced the old partner.
The reference program reports `text_matches: 0` for this pair. Commit a394276 ("the FRONT
keeps the player on a back mismatch") changed the merge rule for this symptom.

## 2. Input contract (agreed with the owner on 17 Dec)

One drop = exactly 2 files:

- one flatbed scan of the fronts and one flatbed scan of the backs of the SAME cards;
- 1 to 9 cards (6 is usual), standard size 2.5 x 3.5 in, bare or in sleeves / toploaders;
- each card is turned in its position between the two scans;
- 600 dpi (300 or more works; less than 200 gives small photos and more flags);
- any file order, any file names. The program decides which sheet is the back.

The /scan page must refuse other drops with a clear text (1 file: "drop the other side
too"; 3 or more files: "drop 2 files: one sheet of fronts and one sheet of backs").
Phone photos are not supported by this method: it needs a constant scale and no perspective.

## 3. Environment

Versions of the working run (other recent versions are probably fine, but these are the
tested ones):

| Part | Version |
|---|---|
| Python | 3.13 |
| opencv-python-headless | 5.0.0 |
| numpy | 2.5.3 |
| scipy | 1.18.1 |
| pillow | 13.0.0 |
| pytesseract | 0.3.13 |
| Tesseract (binary, English data) | 5.3.4 |

```bash
pip install opencv-python-headless numpy scipy pillow pytesseract
sudo apt-get install -y tesseract-ocr      # macOS: brew install tesseract
```

The OpenCV build matters in two ways:

- **Worker processes start with `spawn`** (`multiprocessing.get_context('spawn')` in
  `split_cards.py` and `split_pair.py`). An OpenCV build that uses OpenMP is not safe after
  `fork`: a forked worker hangs before the first sheet (seen on the harness: a 4-sheet run,
  the 34-sheet run and a live job). The tested wheel above uses the `pthreads` framework and
  does not hang with `fork`, but `spawn` is correct for the two builds. On the Cowork machine
  the full 34-sheet run with `spawn` and with `fork` gave identical results: the same
  manifest, the same boxes and OCR words, and 172 byte-identical output images. Do not go
  back to `fork`.
- **Pixel values can differ a little between builds** (resize and rotate code, CPU). The
  boxes, the pairs and the back rotations do not depend on that. The rotation of a front
  with little text does: see section 13.

Tesseract is required. If it is missing the program stops with `status: "error"`; it must
not continue without OCR.

## 4. The procedure, step by step

This is exactly what the working run does.

1. Put the 2 files in an empty work folder. Do not resize them if you can avoid it.
2. Run:
   ```bash
   python3 references/card-scan-splitter/scripts/split_pair.py <file_a> <file_b> --out <work>/out
   ```
   Without `--dpi` the program reads the DPI from each file header; it does not trust 72 or
   96 (screen defaults). A resized copy (canvas output, any re-encode) has NO DPI in its
   header: then `--dpi` is REQUIRED, one value for each file, in the order of the files:
   `--dpi <dpi_a> <dpi_b>`, each = scanner DPI x resize factor of THAT file. The two files
   can have different values. With no header DPI and no `--dpi` the status is `dpi_unknown`:
   the program does not guess. Only if a known DPI finds no card, it tries the standard
   values and flags each card `dpi_estimated`.
3. Read the last line of stdout (one JSON object; the same is in `out/result.json`).
4. Act on `status` (section 6).
5. For `status: "ok"`: show `contact_sheet.jpg` or the previews, and show each card's
   `flags`. Read the fields from the upright previews (section 7).
6. The final photos for eBay are `<n>_front.jpg` and `<n>_back.jpg`: full resolution of the
   input, deskewed, cropped at the card edge plus 0.01 in, upright.

What the program does inside (full specification: `references/card-scan-splitter/SKILL.md`):

1. Find cards on each sheet: fit rectangles of 2.5 x 3.5 in to straight edges, at 100 dpi,
   angles -8 to +8 degrees, portrait and landscape. This finds the card, not the holder.
2. Refine each box at 300 dpi (corner rule), from 5 start positions; check the fit value;
   retry from 24 positions when the fit is below 45.
3. Merge the two halves of an open booklet card.
4. Crop each card from the full-resolution input.
5. OCR each crop in 4 rotations (Tesseract, 200 dpi, `--psm 11`).
6. The sheet with more text is the back.
7. Match cards by position (relations `same`, `mirror_lr`, `mirror_tb`); count the
   identifying words of each back that are also on its front (`text_matches`).
8. Turn each image upright: back by OCR; front by words of its back, then a second OCR,
   then the flip rule.

## 5. Result format

```json
{
 "status": "ok",
 "message": "",
 "files": ["ebay 33.jpeg", "ebay 32.jpeg"],
 "dpi": [600.0, 600.0], "dpi_source": ["metadata", "metadata"],
 "seconds": {"locate_and_ocr": 46.1, "pair_turn_write": 8.1},
 "cards_found": [6, 6], "coverage": [0.68, 0.67],
 "front_file": "ebay 32.jpeg", "back_file": "ebay 33.jpeg",
 "layout_relation": "same", "text_matches": 5, "pair_confirmed_by_text": true,
 "flagged_cards": 0, "contact_sheet": "contact_sheet.jpg",
 "cards": [
  {"card": 1, "flags": [],
   "front": {"box": {"cx": 0, "cy": 0, "w": 0, "h": 0, "angle": 0}, "score": 9.1, "fit": 60.2,
             "cut_off": false, "turns_ccw": 3, "orientation_source": "ocr",
             "file": "1_front.jpg", "preview": "1_front_preview.jpg", "size": [1508, 2108]},
   "back":  {"box": {}, "score": 8.9, "fit": 58.0, "cut_off": false, "turns_ccw": 3,
             "orientation_source": "ocr", "file": "1_back.jpg", "preview": "1_back_preview.jpg",
             "size": [1532, 2110], "text": "RACP COLE PAYTON ROOKIE AUTOGRAPH CARD ..."}}
 ]
}
```

- `dpi` and `dpi_source` have one entry for each input file, in the order of `files`.
  `dpi_source` is `argument`, `metadata`, `estimated` or `unknown`.
- `box` is in pixels of the file as given: centre, width, height, and `angle` in degrees.
  Rotate the scan by `angle` (counter-clockwise, OpenCV convention) about the centre to make
  the card axis-aligned. `turns_ccw` = number of 90 degree counter-clockwise turns after that.
- `cards` are sorted by column, then top to bottom, on the front sheet.
- `back.text` = OCR words of the back (player, team, card code). It is a help for naming and
  for the reader, not a field read.

## 6. What to do for each status and flag

| Result | Action in the app |
|---|---|
| `status: "no_cards"` | Stop. Show `message`. Do NOT fall back to a model path |
| `status: "dpi_unknown"` | Stop. This is a defect of the caller, not of the scan: the page must send the DPI of each file. Show `message` |
| flag `dpi_estimated` (on all cards) | The given DPI found no card and a standard value was used. Show: "check the Scanner DPI setting; look at each crop" |
| `status: "count_mismatch"` | Stop. Show `message` (it names the two counts). The owner scans again |
| `status: "layout_mismatch"` | Stop. Show `message` |
| `status: "error"`, exit code 2 | Stop. Show `message`. It is a crash (bad file, missing library) |
| `status: "ok"`, `pair_confirmed_by_text: false` | The pairs are by position only. Before the merge, ask the reader for each card "same player on front and back?" (`verify_pair`). If half or more of the answers are "no": stop and show "these two sheets do not show the same cards" |
| flag `card_touches_scan_border` | Show: part of the card is possibly outside the scan |
| flags `front_orientation_*`, `back_orientation_not_sure` | Show the rotate button for this card first; a vision model can answer "which of 4 rotations is upright" |
| flag `text_points_to_other_back` | Show: compare front and back |
| flags `low_fit`, `weak_edges`, `box_moved_by_retry` | Show: look at the crop borders |
| flag `booklet` | Show: two halves were merged into one card |

A model answer never changes a box, never deletes a card and never changes a pair. It only
adds or removes a flag, or fills fields.

## 7. Reading the fields

Read after the split, on the upright previews (long edge 1200 px), one card at a time:

1. Read the back: player, team, year, brand, set, card number, insert / subset.
2. Read the front with the back fields in the prompt. The front read returns only:
   parallel, colour, serial number, autograph, relic / patch. It returns `mismatch: true`
   if the front shows a different player than the back fields.
3. Merge: the back is the authority for identity fields (this is `mergeBackAuthority`
   today). On `mismatch: true` do not merge; show the row with the flag `read_mismatch`.

Do not use the reader's `turns_ccw`, `side` or card index for anything on this path.

## 8. Integration in the harness and the app

Measured on the Cowork machine (2 CPU cores): one pair of 600 dpi sheets with 6 cards each
takes 46 to 55 s (`seconds` in the result shows where). That does not fit safely in one request with the 55 s limit
(`HARNESS_SCAN_TIMEOUT_MS`). Use a job:

1. **Upload.** The page sends each of the 2 files in its OWN request (the existing work
   copy: full resolution, JPEG quality 0.85 down to 0.7, below 4 MB). Do not put the two
   files in one request: that halves the size limit and the resolution. The harness stores
   each file and returns an upload id. With each file the page sends ITS `work_dpi` =
   scanner DPI x resize factor of that file. The scanner DPI is read from the ORIGINAL file
   header in the browser (JPEG: JFIF APP0 density or EXIF XResolution; PNG: pHYs); if the
   header has none, the page field ("Scanner DPI", default 600) is used. Canvas output has
   no DPI, so the value must ALWAYS travel as a number. Never omit it.
2. **Start.** New harness tool `split_pair_start(upload_a, upload_b, work_dpi_a, work_dpi_b)`:
   starts `split_pair.py <a> <b> --dpi <work_dpi_a> <work_dpi_b> --out <job folder>` as a
   subprocess and returns a job id at once. The harness stops the subprocess after 180 s
   and reports `status: "error", message: "timeout"`; a job must not run on after the page
   gave up.
3. **Poll.** `split_pair_status(job)` returns `running`, or the JSON result with the
   previews as base64 (12 previews of 1200 px are approximately 2 to 3 MB; if that is over
   the reply cap, return 800 px previews or one card for each request).
4. **Read.** For each card: the existing `read_pair` with the two previews (section 7).
5. **Final photos.** On "confirm", the harness copies `<n>_front.jpg` and `<n>_back.jpg`
   from the job folder to `card-photos/<user>/<card>/`. They are cut from the work copy,
   which is full resolution. The browser-side `cutFinal` is then not necessary on this path.
6. **Clean up.** Delete the job folder after the save or after 24 h.

`references/card-scan-splitter/scripts/pair_job.py` is a tested runner for steps 2, 3, 5 and
6. It uses only the standard library. Wire the three harness tools to its three functions:

| Harness tool | Call | Returns |
|---|---|---|
| `split_pair_start` | `pair_job.start(bytes_a, bytes_b, dpi_a, dpi_b)` | the job id, at once. If only `dpi_a` is given it is used for the two files |
| `split_pair_status` | `pair_job.status(job, previews=True)` | `{"status": "running", "seconds": n}`, or the result of `split_pair.py` plus `preview_b64` for each card side (12 previews of 1000 px: about 3 MB of base64), or `{"status": "error", "message": "timeout: the job was stopped after 180 s"}` |
| `split_pair_collect` | `pair_job.collect(job, card, side)` | the bytes of the full-resolution JPEG |

`pair_job.cleanup(hours=24)` deletes old job folders. Jobs live in the folder of the
environment variable `CARD_JOBS_ROOT`. In the result the two inputs are named `a.jpg` and
`b.jpg` (the first and the second image of `start`): `front_file` tells which one is the front.
Test from a shell: `python3 pair_job.py start <a> <b> --dpi <a> <b>`, then
`python3 pair_job.py wait <job>`.

Remove from the scanner path, after the acceptance tests pass: the fall-back to the model
reply for scanner files, the pairing by drop order, the whole-photo turn from the first
card's `turns_ccw`, `lib/pilePairing.ts` as the pairing for scans (keep it only if phone
photos stay a separate, clearly labelled mode), and the separate `scan_sheet` geometry +
`pair_sheets` calls (the job does the two steps with the same code).

## 9. Acceptance tests

A. Regression on the 34 sample sheets (owner's folder `session 1`, `ebay 0` to `ebay 35`):

```bash
python3 references/card-scan-splitter/scripts/split_cards.py <session 1> /tmp/out --jobs 2
python3 references/card-scan-splitter/tests/compare_manifest.py \
        references/card-scan-splitter/tests/golden_manifest.json /tmp/out/manifest.json
```
Expected last lines:
`17 expected pairs, 86 cards, 0 errors, 1 rotation differences (0 flagged for review, 1 not flagged)`
and `PASS`. The one difference is pair 14 card 1 (the acetate relic card): the expected file
has the value that a person checked, the program gives another one. Each rotation
difference is printed with the orientation source and with "FLAGGED for review" or "NOT
flagged". The expected file was regenerated on 17 Dec with the code of main 87dc973; the
run with `spawn` and the run with `fork` both print these lines.

B. `split_pair.py` on single pairs. Results of the working run on 17 Dec:

| Input | Expected result |
|---|---|
| `ebay 33.jpeg` + `ebay 32.jpeg` of 14 Dec (backs given first), no `--dpi` | `ok`, dpi 600 from metadata, front = `ebay 32.jpeg`, 6 cards, `text_matches` 5, 0 flags, all turns 3 / 3 |
| The 100 dpi pair of 16 Dec (948 x 826 px), with the wrong `--dpi 600` | `ok`, `dpi_source` `estimated`, dpi 100, 6 cards, all 6 pairs correct, flag `dpi_estimated` on all 6 (122 s: the estimate is slow) |
| Work copies of `ebay 32` + `ebay 33` as the page of v0.5.21 makes them (3034 x 3472 px and 3558 x 4072 px, no DPI in the header), with `--dpi 367.3 430.7` | `ok`, 6 cards, `text_matches` 5, 0 flags, all turns 3 / 3, 46 s |
| The same work copies with no `--dpi` | `dpi_unknown` after 1 s |
| `ebay 34` + `ebay 35` of 14 Dec, resized to 1758 px wide, `--dpi 259.87` | `ok`, 4 cards, front turns 0 2 0 2, back turns 0 0 0 1, 1 flag (`box_moved_by_retry` on the Sonny Styles back) |
| `ebay.jpeg` (16 Dec) + `ebay 1.jpeg` (13 Dec): not the same cards | `ok`, `text_matches` 0, `pair_confirmed_by_text: false`, flag `pairing_by_position_only` on all 6 |
| A 6-card sheet + a 3-card sheet | `count_mismatch`, `cards_found` [6, 3] |

C. End to end in the app with one correct pair at 600 dpi: 6 rows, each front with its own
back, all 12 photos upright and 1500 x 2100 px (plus or minus 40 px), no row from a model
path. Record the time from drop to rows.

## 10. Rules for the implementing agent

1. Call `split_pair.py` as a subprocess. Do not port it to TypeScript and do not split it
   into separate tools again.
2. Do not change the constants in `geometry.py`. If a test fails, report the failure.
3. Do not add a fallback that hides a status. Each status in section 6 reaches the owner
   as text.
4. Run test A after each change of the reference files, and test B after each change of
   the harness tool. Paste the output in `docs/HANDOFF.md`.
5. The reference files in this repository are the source. If the harness keeps a copy
   (`scanref/`), replace the copy as a whole; do not edit it.

## 11. Known limits

- A front with text in two directions can get a wrong rotation without a flag (1 of 86
  cards in the sample: the acetate relic card in `ebay 28`). The rotate button stays.
- A sheet pair with no readable text on the fronts cannot be confirmed by text; the reader
  check of section 6 covers it.
- Cards of another size (slabs, minis, thick booklets) are not found. Sizes are the
  `sizes_in` argument of `detect_cards`.
- Skew above 8 degrees is not found.
- The harness side of section 8 is a design. It was not run: the harness code is not in
  this repository and was not read by the author of this guide.

## 12. First live test of the job flow (17 Dec 15:53, app v0.5.21) and its cause

The owner dropped `ebay 32.jpeg` + `ebay 33.jpeg` (a correct pair, 600 dpi). The page showed
"The measured path could not run (The measured engine took longer than 8 minutes.)" and then
"The harness reader failed: The operation was aborted due to timeout" for the two files.

Reproduced on the Cowork machine with work copies made the way `docs/HANDOFF.md` describes
the page (each file shrunk until it is below 2.1 MB base64, no DPI in the canvas output):

1. The two copies get DIFFERENT resize factors (367 dpi and 431 dpi for this pair), because
   each file is shrunk until it fits. The page sends `work_dpi` only when the two factors are
   equal, so it sent none.
2. `split_pair.py` of the first version (PR 70) then estimated the DPI. Its candidate list
   included 100 to 200 dpi; on a 3000 to 4000 px image that makes the search image 9 to 16
   times too large. The run did not end in 170 s here. This was a defect of the reference
   program. It is corrected in this version: no guess without a DPI (`dpi_unknown` after
   1 s), and the estimate tries only values that give a plausible flatbed size.
3. The first version accepted only ONE DPI for the two files. This version accepts one value
   for each file.

With `--dpi 367.3 430.7` the same two work copies give the correct result in 46 s.

The second message (reader timeout on each file) came from the per-file path that the page
starts as a fallback. Probable cause: the first job was still running on the harness and
used the CPU. This was not measured.

The code that omits the value: `app/scan/page.tsx`, job flow, the line
`work_dpi: same ? jobWorkDpi(fa.dpi, sa.k) : undefined`.

Correction in the page (v0.5.22, in the same pull request as this section): the job flow
shrinks the two files by the SAME factor (the larger copy is made again at the smaller
factor) and ALWAYS sends `work_dpi` = scanner DPI x that factor. The scanner DPI is the file
header value, or the page field when the header has none. Then one `work_dpi` is correct for
the two files and the existing `split_pair_start(work_dpi)` call works. This was tested as
pure logic only (`jobPairWorkDpi`); it was not run in a browser against the live harness.
The per-file values below are the complete correction.

Changes that follow (they are also in sections 4, 6 and 8):

- Page: send each file in its own upload request at full resolution, and send `work_dpi`
  for EACH file, always.
- Harness: pass the two values as `--dpi <a> <b>`; stop a job after 180 s; replace the
  `scanref` copy of the reference files as a whole with this version.
- Page: when the job fails, show the status text. Do not start the per-file path for a
  2-file scanner drop: it runs the method that fails and it loads the harness again.

## 13. The rotation gate on the harness (17 Dec): 9 differences, same Tesseract

On the harness the 34-sheet test gave 17 of 17 pairs, 86 cards, every front with its own
back, every box in tolerance, and 9 rotation differences (the gate allows 2). All 9 are
fronts with little text. Tesseract is 5.3.4 on the two machines, so the version is not the
cause.

What the expected file is: the result of the program on the Cowork machine, checked by eye
on contact sheets, with one value corrected by hand. It is the correct rotation of each
image, not only "what one machine printed". A regeneration on the Cowork machine therefore
gives the same 172 rotations again (done on 17 Dec: the same pairs, counts and rotations as
before; 5 boxes moved by more than 1 px). It cannot make the harness pass, and the expected
file must not be regenerated on a machine whose output was not checked by eye.

Probable cause of the 9: small pixel differences between the OpenCV builds change what
Tesseract reads on fronts with little text. Measured on the Cowork machine: of the 86 fronts,
13 get their rotation from the second OCR try (`ocr2`) and 1 from the flip rule. When noise
of 1 grey level is added to each front crop, 7 fronts change their orientation source, 2
become "not sure" and 1 becomes sure of a wrong rotation. With a shift of half a pixel, 13
change their source and 3 become "not sure". So the front rotation of approximately 14 of
86 cards depends on single words that Tesseract reads or does not read. This is a weakness
of the method on text-poor fronts, not a defect of the harness.

What is necessary to decide the next step: the output lines of `compare_manifest.py` from
the harness run. The new version prints, for each difference, the orientation source and
"FLAGGED for review" or "NOT flagged".

- A difference that is FLAGGED is a card that the program marked as not sure. In the app the
  owner sees the flag and the rotate button. That is the designed behaviour.
- A difference that is NOT flagged is a silent wrong rotation. Each one is a defect to
  correct in the program (a separate task: make the front rotation robust, for example
  with a vote over small changes of the crop, and test it on the two machines).

The gate is not changed here. Possible decision of the owner: count only the NOT flagged
differences against the limit of 2, and report the flagged ones as a number.
