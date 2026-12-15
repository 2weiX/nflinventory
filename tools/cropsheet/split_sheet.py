#!/usr/bin/env python3
"""Stage A of the S15c crop cascade: split a flatbed sheet into one band per card.

This is a FAITHFUL port of cut13.py (Dennis's scan-6 cowork sessions; the real script
arrived via the uploads share 2026-12-03 and supersedes the earlier clean-room port,
which derived the grid from gap structure and could not split sheets whose toploaders
touch). The contract with lib/sheetSplit.ts is unchanged: JSON list of
    {bbox:[x,y,w,h], long_px, short_px, work_scale, col, row, widened, size_ok, refined}
in ORIGINAL pixels.

    python3 split_sheet.py IMG [-o outdir] [--rows N] [--cols N] [--pad P] [--refine]
                             [--max-edge N] [--scan-scale S]

The grid (rows x cols) is an INPUT, per cut13: the caller knows the layout; deriving it
from gap structure fails when holders touch. Irregular sheets (staggered rows, unequal
columns, booklets) are the cut15 case and are not auto-split: they are scanned one card
at a time or cut with an explicit per-sheet spec (future: --spec JSON, cut15.shape).

Orientation is not decided here (stage 3 reads it per card), but like cut13 the crop is
rotated to portrait on output. With --refine each band is snapped to the card extent by
cut15's refine() (longest-run + aspect + physical size), falling back to the band.
"""
import argparse
import json
import os
import sys

# Decompression-bomb guard: opencv reads this when it is imported, so it must be set first. ~120 Mpx covers a
# 600 dpi flatbed sheet with room to spare; anything bigger is refused by imread (which returns None below).
os.environ.setdefault("OPENCV_IO_MAX_IMAGE_PIXELS", str(120_000_000))

import cv2
import numpy as np

MIN_EDGE = 4  # px: the smallest image the 1/4-scale work pass can take

# Physical card size at the reference scan resolution (findings doc, stage 2).
LONG_RANGE = (2120, 2700)
SHORT_RANGE = (1520, 1940)


def loose_fg(bgr):
    """Loose foreground mask: local background division g/bg < 0.992 OR saturation > 10.

    cut13's exact estimator: the background is a MEDIAN blur computed at 1/8 resolution
    (median is robust to the cards themselves; a Gaussian bg estimate is dragged toward
    the cards and loses pale backs on white paper). Work happens at 1/4 scale in bands().
    """
    g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    h, w = g.shape
    small = cv2.resize(g, (max(w // 8, 8), max(h // 8, 8))).astype(np.uint8)
    bg = np.maximum(cv2.resize(cv2.medianBlur(small, 31).astype(np.float32), (w, h)), 1.0)
    sat = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)[:, :, 1].astype(np.float32)
    return ((((g / bg) < 0.992) | (sat > 10)).astype(np.uint8)) * 255


def bands(prof, n, length, sc):
    """Split a projection profile into n bands at its deepest interior gaps.

    cut13's exact logic: the holders touch, so an even grid drifts; the gaps are where
    the truth is. For each expected boundary take the nearest real gap within
    +/- L/n*0.22, and among those the DEEPEST (the real gap between holders) - a shallow
    dip inside a card can be closer to the expected line than the true gap. A boundary
    with no near gap falls back to the expected position (correct for well-spaced sheets).
    """
    k = np.ones(9) / 9.0
    p = np.convolve(prof, k, "same")
    L = len(p)
    runs = []
    i = 0
    while i < L:
        if p[i] < 0.80:
            j = i
            while j < L and p[j] < 0.80:
                j += 1
            runs.append((i, j, float(p[i:j].min())))
            i = j
        else:
            i += 1
    inner = [((r[0] + r[1]) // 2, r[2]) for r in runs if r[0] > L * 0.06 and r[1] < L * 0.94]
    cuts = []
    for i in range(n - 1):
        want = L * (i + 1) / n
        near = [(g, d) for g, d in inner if abs(g - want) <= L / n * 0.22]
        cuts.append(int(min(near, key=lambda gd: gd[1])[0]) if near else int(want))
    cuts = sorted(cuts)
    edges = [0] + cuts + [L]
    return [(edges[i] * sc, edges[i + 1] * sc) for i in range(n)]


def refine(cell, scan_scale=1.0):
    """cut15's snap: the card's real extent inside a cell that holds exactly one card.

    Longest foreground run per axis at 0.22, aspect gate, then the physical size gate
    (a real card at the REFERENCE scan resolution is 2120-2700 x 1520-1940 px; scan_scale
    scales those ranges for smaller fixtures). Returns None when the snap is
    untrustworthy - the caller keeps the band. The findings doc's rule: overlapping bands
    are fine, a sliver of a neighbour is cosmetic, a clipped card isn't.
    """
    h, w = cell.shape[:2]
    sc = 4
    s = cv2.resize(cell, (max(w // sc, 8), max(h // sc, 8)))
    m = (loose_fg(s) // 255).astype(float)

    def longest(prof, thr):
        best = (0, 0, 0)
        i = 0
        L = len(prof)
        while i < L:
            if prof[i] > thr:
                j = i
                while j < L and prof[j] > thr:
                    j += 1
                if j - i > best[0]:
                    best = (j - i, i, j)
                i = j
            else:
                i += 1
        return best[1], best[2]

    y0, y1 = longest(m.mean(axis=1), 0.22)
    x0, x1 = longest(m.mean(axis=0), 0.22)
    y0, y1, x0, x1 = y0 * sc, y1 * sc, x0 * sc, x1 * sc
    bw, bh = x1 - x0, y1 - y0
    ar = bw / max(bh, 1)
    if not (0.58 < ar < 0.88 or 1.14 < ar < 1.72):
        return None
    lo, sh = max(bw, bh), min(bw, bh)
    if not (LONG_RANGE[0] * scan_scale < lo < LONG_RANGE[1] * scan_scale
            and SHORT_RANGE[0] * scan_scale < sh < SHORT_RANGE[1] * scan_scale):
        return None
    return x0, y0, x1, y1


def split_sheet(img, rows=3, cols=2, pad=0.040, scan_scale=1.0, do_refine=False):
    """cut13's run(): grid bands at 1/4 work scale, crops from the full-res original.

    Returns the full record list (bbox, size_ok, refined, ...); the CLI adds file output
    on top, so direct callers and the JSON contract share one code path.
    """
    H, W = img.shape[:2]
    sc = 4
    # the bands are found at 1/4 scale: an image with fewer work pixels than grid cells cannot be split
    # (cv2.resize would die on an empty target with an opaque assertion)
    if H // sc < rows or W // sc < cols:
        raise ValueError(f"image too small to split ({W}x{H} px for a {rows}x{cols} grid)")
    s = cv2.resize(img, (W // sc, H // sc))
    m = (loose_fg(s) // 255).astype(float)
    rb = bands(m.mean(axis=1), rows, H, sc)
    cb = bands(m.mean(axis=0), cols, W, sc)
    records = []
    for r, (y0, y1) in enumerate(rb):
        for c, (x0, x1) in enumerate(cb):
            py = int((y1 - y0) * pad)
            px = int((x1 - x0) * pad)
            a = max(0, y0 - py)
            b = min(H, y1 + py)
            e = max(0, x0 - px)
            f = min(W, x1 + px)
            crop = img[a:b, e:f]
            x, y, w, h = e, a, f - e, b - a
            refined = False
            if do_refine:
                q = refine(crop, scan_scale)
                if q:
                    rx0, ry0, rx1, ry1 = q
                    crop = crop[ry0:ry1, rx0:rx1]
                    x, y, w, h = e + rx0, a + ry0, rx1 - rx0, ry1 - ry0
                    refined = True
            lo, sh = max(w, h), min(w, h)
            size_ok = (LONG_RANGE[0] * scan_scale < lo < LONG_RANGE[1] * scan_scale
                       and SHORT_RANGE[0] * scan_scale < sh < SHORT_RANGE[1] * scan_scale)
            records.append({
                "bbox": [int(x), int(y), int(w), int(h)],
                "long_px": int(lo), "short_px": int(sh),
                "work_scale": 1.0,
                "col": c, "row": r,
                "widened": False, "size_ok": bool(size_ok), "refined": bool(refined),
                "crop": crop,
            })
    return records


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("-o", "--outdir")
    ap.add_argument("--rows", type=int, default=3)
    ap.add_argument("--cols", type=int, default=2)
    ap.add_argument("--pad", type=float, default=0.040)
    ap.add_argument("--refine", action="store_true")
    ap.add_argument("--max-edge", type=int, default=None, help="downsize written crops to at most N px on the long side")
    ap.add_argument("--scan-scale", type=float, default=1.0, help="fixture scale vs the reference scan resolution (scales the physical size guard)")
    a = ap.parse_args(argv)

    img = cv2.imread(a.image)
    if img is None:
        print(json.dumps({"error": "unreadable image"}))
        return 2

<<<<<<< HEAD
    if min(img.shape[:2]) < MIN_EDGE:
        # the 1/4-scale work image would be empty and cv2.resize would crash
        print(json.dumps({"error": f"image too small (under {MIN_EDGE} px on a side)"}))
        return 2

    records = split_sheet(img, a.rows, a.cols, a.pad, a.scan_scale, a.refine)
=======
    try:
        records = split_sheet(img, a.rows, a.cols, a.pad, a.scan_scale, a.refine)
    except ValueError as e:
        print(json.dumps({"error": str(e)}))
        return 2
>>>>>>> ovn/eng-hardening
    for i, rec in enumerate(records):
        crop = rec.pop("crop")
        # cut13's output rule: rotate to portrait on the way out. The test is on the card's own extent (the refined
        # bbox when the refine snapped, else the band), which is exactly the crop's shape.
        w, h = rec["bbox"][2], rec["bbox"][3]
        if w > h:
            crop = cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE)
        if a.max_edge and max(crop.shape[:2]) > a.max_edge:
            sc = a.max_edge / max(crop.shape[:2])
            crop = cv2.resize(crop, (int(crop.shape[1] * sc), int(crop.shape[0] * sc)), interpolation=cv2.INTER_AREA)
        if a.outdir:
            os.makedirs(a.outdir, exist_ok=True)
            cv2.imwrite(os.path.join(a.outdir, f"card_{i + 1:02d}.jpg"), crop, [cv2.IMWRITE_JPEG_QUALITY, 94])
    print(json.dumps(records))
    return 0


if __name__ == "__main__":
    sys.exit(main())
