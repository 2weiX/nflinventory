#!/usr/bin/env python3
"""Stage A of the S15c crop cascade: split a flatbed sheet into one band per card.

Algorithm from Dennis's scan-6 cowork sessions, documented in
docs/reference/scan-pipeline-findings.md (stages 1-2); clean-room port from that document.

    python3 split_sheet.py IMG [-o outdir] [--scan-scale S] [--pad P] [--refine] [--max-edge N]

Prints a JSON list to stdout, one record per band:
    {bbox:[x,y,w,h], long_px, short_px, work_scale, col, row, widened, size_ok}
bbox and long_px/short_px are in ORIGINAL pixels. Orientation (portrait/landscape) is not
decided here: stage 3 reads it per card, so the raw band is reported as it lies on the sheet.
With -o the crops are written as <outdir>/card_NN.jpg (column-major: left column top to bottom,
then the next column). With --refine each size_ok band is run through refine_card.refine; when it
finds a card quad the crop is the perspective-warped card and the record gains refined:true and
quad (sheet pixels), otherwise the plain band is kept (refined:false). --max-edge N downsizes the
written crops to at most N px on the long side (records stay in original pixels).
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np

# Physical card size at the reference scan resolution (findings doc, stage 2), original px.
LONG_RANGE = (2120, 2700)
SHORT_RANGE = (1520, 1940)
WIDEN_BELOW = 1900  # a band whose long side is under this clips whatever it holds
WIDEN_TO = 2400  # ...so it is widened to this long side (bigger than a card is fine)

WORK_LONG = 2400  # long side of the analysis image
BG_RATIO = 0.992  # g / local background below this is foreground
SAT_MIN = 10  # or HSV saturation above this
COVER_GAP = 0.80  # relative coverage below this is a gap run
WINDOW_FRAC = 0.22  # expected boundary +/- this fraction of a cell
SIGNIFICANT_DEPTH = 0.5  # runs this deep count towards N; shallower ones are design dips
MIN_CAND_DEPTH = 0.15
OCC_MIN = 0.05  # coverage above this counts as occupied (extent detection)
TRIM_COVER = 0.10  # empty margin trimmed off a cell below this coverage
LEEWAY = 0.04


def foreground_mask(bgr, bg_kernel):
    """Loose mask: local background division (g/bg < 0.992) OR saturation > 10."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    sat = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)[:, :, 1]
    h, w = gray.shape
    ds = 8
    small = cv2.resize(gray, (max(1, w // ds), max(1, h // ds)), interpolation=cv2.INTER_AREA)
    k = int(min(max(3, bg_kernel / ds), min(small.shape))) | 1
    # bg must be the paper, so the kernel is bigger than any card: a max filter finds it
    bg = cv2.dilate(small, np.ones((k, k), np.uint8))
    bg = cv2.GaussianBlur(bg, (0, 0), max(1.0, k / 4))
    bg = cv2.resize(bg, (w, h), interpolation=cv2.INTER_LINEAR)
    mask = ((gray / np.maximum(bg, 1.0)) < BG_RATIO) | (sat > SAT_MIN)
    mask = mask.astype(np.uint8)
    return cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))


def _runs(flag):
    d = np.diff(np.concatenate(([0], flag.astype(np.int8), [0])))
    return list(zip(np.nonzero(d == 1)[0].tolist(), np.nonzero(d == -1)[0].tolist()))


def _candidates(cover, rel, lo, hi):
    out = []
    for s, e in _runs(rel[lo:hi] < COVER_GAP):
        s, e = s + lo, e + lo
        seg = cover[s:e]
        deepest = np.nonzero(seg <= seg.min() + 0.02)[0]
        out.append({"s": s, "e": e, "c": s + int(np.median(deepest)),
                    "depth": 1.0 - float(rel[s:e].min())})
    return out


def analyse_axis(cover, window, min_cell):
    """Return (lo, hi, cuts) for one axis: occupied extent and the cut positions between cells.

    Gaps are runs where coverage (relative to the local plateau, so a short column does not
    read as a gap) drops below 0.80. N is derived from the count of deep runs. Each expected
    boundary then takes the DEEPEST candidate within +/-22% of a cell, not the nearest.
    """
    cover = cover.astype(np.float32)
    occ = np.nonzero(cover > OCC_MIN)[0]
    if occ.size == 0:
        return None
    plateau = cv2.dilate(cover[None, :], np.ones((1, 2 * window + 1), np.uint8))[0]
    rel = cover / np.maximum(plateau, 1e-6)
    lo, hi = int(occ[0]), int(occ[-1]) + 1
    while hi > lo:  # runs touching an end are margin, not gaps: move the extent inwards
        runs = _runs(rel[lo:hi] < COVER_GAP)
        if runs and runs[0][0] == 0:
            lo += runs[0][1]
        elif runs and runs[-1][1] == hi - lo:
            hi = lo + runs[-1][0]
        else:
            break
    if hi <= lo:
        return None
    cands = _candidates(cover, rel, lo, hi)
    cands = [c for c in cands if lo < c["c"] < hi]

    sig = []
    for c in sorted((c for c in cands if c["depth"] >= SIGNIFICANT_DEPTH), key=lambda c: -c["depth"]):
        pts = [lo, hi] + [x["c"] for x in sig]
        if all(abs(c["c"] - p) >= min_cell for p in pts):
            sig.append(c)
    sig_cuts = sorted(c["c"] for c in sig)
    n = len(sig_cuts) + 1
    if n == 1:
        return lo, hi, []

    cell = (hi - lo) / n
    chosen = []
    for k in range(1, n):
        expect = lo + k * cell
        near = [c for c in cands if c["depth"] >= MIN_CAND_DEPTH and abs(c["c"] - expect) <= WINDOW_FRAC * cell]
        if not near:
            break
        best = max(near, key=lambda c: (round(c["depth"], 2), -abs(c["c"] - expect)))
        chosen.append(best["c"])
    edges = [lo] + chosen + [hi]
    ok = len(chosen) == n - 1 and all(b - a >= min_cell for a, b in zip(edges, edges[1:]))
    return lo, hi, (chosen if ok else sig_cuts)


def _trim(mask, x0, y0, x1, y1):
    """Drop empty margin inside a cell so the band hugs the card (leeway is added later)."""
    sub = mask[y0:y1, x0:x1]
    xs = np.nonzero(sub.mean(0) >= TRIM_COVER)[0]
    ys = np.nonzero(sub.mean(1) >= TRIM_COVER)[0]
    if xs.size == 0 or ys.size == 0:
        return None
    return x0 + int(xs[0]), y0 + int(ys[0]), x0 + int(xs[-1]) + 1, y0 + int(ys[-1]) + 1


def size_guard(bbox, img_w, img_h, scan_scale=1.0):
    """Hard physical size check. Returns (bbox, widened, size_ok).

    Under ~1900 px long side (scaled) the band is widened: a fallback bigger than a card is
    cosmetic, a clipped card is not. A band outside the 2120-2700 x 1520-1940 box is flagged
    size_ok=False: keep the band, do not refine.
    """
    x, y, w, h = bbox
    widened = False
    if max(w, h) < WIDEN_BELOW * scan_scale:
        f = WIDEN_TO * scan_scale / max(w, h)
        cx, cy, nw, nh = x + w / 2, y + h / 2, w * f, h * f
        x0, y0 = max(0, round(cx - nw / 2)), max(0, round(cy - nh / 2))
        x1, y1 = min(img_w, round(cx + nw / 2)), min(img_h, round(cy + nh / 2))
        x, y, w, h = x0, y0, x1 - x0, y1 - y0
        widened = True
    long_, short = max(w, h), min(w, h)
    ok = (LONG_RANGE[0] * scan_scale <= long_ <= LONG_RANGE[1] * scan_scale
          and SHORT_RANGE[0] * scan_scale <= short <= SHORT_RANGE[1] * scan_scale)
    return [int(x), int(y), int(w), int(h)], widened, bool(ok)


def split_sheet(img, scan_scale=1.0, pad=None, work_long=WORK_LONG):
    """Split a BGR sheet image into card bands. Returns the list of records (see module doc)."""
    H, W = img.shape[:2]
    ws = min(1.0, work_long / max(H, W))
    work = cv2.resize(img, None, fx=ws, fy=ws, interpolation=cv2.INTER_AREA) if ws < 1 else img
    s = scan_scale * ws  # physical guard scale in work pixels
    mask = foreground_mask(work, bg_kernel=1.3 * LONG_RANGE[1] * s)
    window = max(2, int(0.3 * SHORT_RANGE[0] * s))
    min_cell = int(0.5 * SHORT_RANGE[0] * s)
    leeway = LEEWAY if pad is None else pad

    cols = analyse_axis(mask.mean(0), window, min_cell)
    if cols is None:
        return []
    xe = [cols[0]] + cols[2] + [cols[1]]
    out = []
    for ci, (xa, xb) in enumerate(zip(xe, xe[1:])):
        rows = analyse_axis(mask[:, xa:xb].mean(1), window, min_cell)
        if rows is None:
            continue
        ye = [rows[0]] + rows[2] + [rows[1]]
        for ri, (ya, yb) in enumerate(zip(ye, ye[1:])):
            t = _trim(mask, xa, ya, xb, yb)
            if t is None:
                continue
            x0, y0, x1, y1 = (v / ws for v in t)
            px, py = (x1 - x0) * leeway, (y1 - y0) * leeway
            x0, y0 = max(0, round(x0 - px)), max(0, round(y0 - py))
            x1, y1 = min(W, round(x1 + px)), min(H, round(y1 + py))
            bbox, widened, ok = size_guard([x0, y0, x1 - x0, y1 - y0], W, H, scan_scale)
            out.append({"bbox": bbox, "long_px": max(bbox[2:]), "short_px": min(bbox[2:]),
                        "work_scale": round(ws, 6), "col": ci, "row": ri,
                        "widened": widened, "size_ok": ok})
    return out


def crop(img, bbox):
    x, y, w, h = bbox
    return img[y:y + h, x:x + w]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("image")
    ap.add_argument("-o", "--outdir", help="write crops as card_NN.jpg here")
    ap.add_argument("--scan-scale", type=float, default=1.0,
                    help="this scan's resolution relative to the reference (default 1.0)")
    ap.add_argument("--pad", type=float, default=None,
                    help="leeway fraction per side instead of 0.04 (0.075 for tight holders)")
    ap.add_argument("--refine", action="store_true",
                    help="refine each size_ok band to the card quad (refine_card) and write the warped card")
    ap.add_argument("--max-edge", type=int, default=None, help="downsize written crops to this long side")
    args = ap.parse_args(argv)
    from refine_card import refine, warp_card  # lazy: refine_card imports this module's constants
    img = cv2.imread(args.image, cv2.IMREAD_COLOR)
    if img is None:
        print(f"cannot read image: {args.image}", file=sys.stderr)
        return 2
    cards = split_sheet(img, args.scan_scale, args.pad)
    if args.outdir:
        os.makedirs(args.outdir, exist_ok=True)
    for i, c in enumerate(cards, 1):
        out = crop(img, c["bbox"])
        c["refined"] = False
        if args.refine and c["size_ok"]:
            res = refine(out, args.scan_scale)
            if res:
                x, y = c["bbox"][:2]
                c["quad"] = [[qx + x, qy + y] for qx, qy in res["quad"]]
                c["refined"] = True
                out = warp_card(out, res["quad"])
        if args.outdir:
            if args.max_edge and max(out.shape[:2]) > args.max_edge:
                k = args.max_edge / max(out.shape[:2])
                out = cv2.resize(out, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
            cv2.imwrite(os.path.join(args.outdir, f"card_{i:02d}.jpg"), out, [cv2.IMWRITE_JPEG_QUALITY, 95])
    json.dump(cards, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
