# cropsheet: S15c stage-A/B crop service

Two classical, CPU-only steps that turn a flatbed sheet of toploaders into per-card crops.
Algorithm from Dennis's scan-6 cowork sessions, documented in
`docs/reference/scan-pipeline-findings.md` (clean-room port from that document).
Stage B's geometry is borrowed from neonbinder/neonbinder-app, `cropper/tiered.py`, MIT
(cardlister issue thread; see docs/STORIES.md External references). No BiRefNet, no SAM.

```
sheet scan --split_sheet.py--> bands (one per card) --refine_card.py--> quad or null (keep band)
```

## Setup and use

```
cd tools/cropsheet
python3 -m venv .venv && .venv/bin/pip install opencv-python-headless numpy   # .venv is git-ignored
.venv/bin/python split_sheet.py sheet.jpg -o crops/          # JSON on stdout, crops/card_NN.jpg
.venv/bin/python refine_card.py crops/card_01.jpg -o card.jpg  # quad JSON, optional warped card
.venv/bin/python -m unittest test_split -v
```

`--scan-scale S` says how this scan's resolution compares to the reference (default 1.0: a
card is 2120-2700 x 1520-1940 px). `split_sheet.py --pad 0.075` replaces the 4% leeway where
holders are very tight.

## Stage A: `split_sheet.py`

1. Loose foreground mask: local background division (g/bg < 0.992) or saturation > 10. The
   background is the paper, found with a max filter wider than any card, so the mask assumes
   holders/cards are darker or more saturated than the paper (pale backs on white paper work).
2. Project onto the column axis, then per column onto the row axis. A gap is a run where
   coverage, relative to the local plateau, drops below 0.80. The row pass is per column, so
   staggered sheets (3+2, or one item spanning two rows) need no shared row boundary.
3. N is derived from the count of deep gaps (depth >= 0.5), never assumed. Each expected
   boundary then takes the **deepest** gap within +/-22% of a cell, not the nearest, so a
   shallow dip inside a card design loses to the real seam.
4. Each cell is trimmed of empty margin, then given 4% leeway per side.
5. Size guard (original px, scaled by `--scan-scale`): a band under 1900 px long side is
   widened to ~2400 (overlap is fine; a clipped card is not). A band outside 2120-2700 x
   1520-1940 gets `size_ok: false`: keep the band, do not refine.

Output per band: `bbox [x,y,w,h]` (original px), `long_px`, `short_px`, `work_scale`, plus
`col`, `row`, `widened`, `size_ok`. Order is column-major (left column top to bottom, then the
next). Work resolution is bounded (long side 2400); crops always come from the original.

## Stage B: `refine_card.py`

Candidates: LAB distance from the border colour at L-weights 0.5 and 1.0, plus Canny hulls.
Each: components, merge close fragments, hull, `minAreaRect`. If hull/rect >= 0.9 it is
rectangular and the corners come from a 4-line fit; a corner more than ~12 deg from 90 means a
line was dragged, so the oriented box is used instead. Candidates are scored by the background
residual of a provisional work-res crop; frame-filling ones are demoted x0.4 and never pass QC.
If the input band is already card-sized, the refine must land card-sized too, else `null`.
`null` means the caller keeps the band. `warp_card()` snaps the warp to 2.5:3.5 within 6%.

## Not in scope here

- **Stage 3, orientation.** Portrait/landscape, 90/180 degree errors and front/back direction
  are read per card from the image, never predicted. Bands and quads are reported as they lie
  on the sheet.
- **Stage 4, identifying and pairing.** Binding a crop to a draft by the card number on the
  back, and front/back sheet pairing.
- Wiring into the Next.js app (the next round), and contact-sheet verification (look at them;
  automated clip detection does not work, per the findings doc).

Known limits: two holders with no visible seam merge into one band (flagged `size_ok: false`);
the mask assumes paper brighter than the holders; tests are synthetic and run at 0.25 scale.
