#!/usr/bin/env python3
"""Stage B of the S15c crop cascade: refine one card band to the card's quad. Classical only.

Geometry stage borrowed from neonbinder/neonbinder-app, cropper/tiered.py (MIT, on the
cardlister issue thread; see docs/STORIES.md External references). No BiRefNet, no SAM.

    python3 refine_card.py IMG [-o warped.jpg] [--scan-scale S]

Prints {"quad": [[x,y]x4] | null, ...} in input pixels, ordered TL,TR,BR,BL. null means "keep
the band". Candidates: LAB background distance at L-weights 0.5 and 1.0, plus Canny hulls; each
is scored by the background residual of a provisional work-res crop.
"""
import argparse
import json
import sys

import cv2
import numpy as np

from split_sheet import LONG_RANGE, SHORT_RANGE

WORK_LONG = 1000
RECT_MIN = 0.9  # hull area / minAreaRect area: at or above, the shape is a rectangle
ASPECT = 2.5 / 3.5  # short / long of a card
ASPECT_TOL = 0.06  # snap the warp to 2.5:3.5 when within this relative tolerance
MAX_CORNER_DEV = 12.0  # degrees from 90: more means a fitted line was dragged
MIN_FRAG = 0.01  # component area (fraction of image) below which it is noise
MERGE_GAP = 0.025  # fragments closer than this fraction of the long side are one object
MIN_LAB_THRESHOLD = 8.0
OTSU_CAP = 0.2  # fraction of the 99.5th-percentile distance
BG_NEAR = 6.0  # LAB distance below which a pixel looks like background
FRAME_EDGE = 0.015  # quad bbox within this fraction of all four borders = frame-filling
FRAME_DEMOTE = 0.4
QC_SCORE = 0.6
QC_ASPECT = (1.25, 1.60)  # long / short


def order_quad(pts):
    pts = np.asarray(pts, np.float32).reshape(4, 2)
    s, d = pts.sum(1), np.diff(pts, axis=1).ravel()
    return np.array([pts[s.argmin()], pts[d.argmin()], pts[s.argmax()], pts[d.argmax()]], np.float32)


def quad_dims(q):
    w = (np.linalg.norm(q[1] - q[0]) + np.linalg.norm(q[2] - q[3])) / 2
    h = (np.linalg.norm(q[3] - q[0]) + np.linalg.norm(q[2] - q[1])) / 2
    return float(w), float(h)


def _lab_distance(lab, bg, l_weight):
    d = lab - bg
    return np.sqrt((l_weight * d[:, :, 0]) ** 2 + d[:, :, 1] ** 2 + d[:, :, 2] ** 2)


def _border_color(lab):
    h, w = lab.shape[:2]
    t = max(2, int(0.015 * max(h, w)))
    ring = np.concatenate([lab[:t].reshape(-1, 3), lab[-t:].reshape(-1, 3),
                           lab[:, :t].reshape(-1, 3), lab[:, -t:].reshape(-1, 3)])
    return np.median(ring, axis=0)


def _lab_mask(dist):
    top = float(np.percentile(dist, 99.5))
    if top < MIN_LAB_THRESHOLD:
        return None
    d8 = np.clip(dist * (255.0 / top), 0, 255).astype(np.uint8)
    t, _ = cv2.threshold(d8, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    # Otsu, capped so a faint holder outline is not lost to saturated print colours
    thr = max(min(t * top / 255.0, OTSU_CAP * top), MIN_LAB_THRESHOLD)
    mask = (dist > thr).astype(np.uint8)
    k = max(3, int(0.01 * max(mask.shape))) | 1
    return cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))


def _canny_mask(gray):
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    med = float(np.median(blur))
    edges = cv2.Canny(blur, max(10, 0.66 * med), max(30, 1.33 * med))
    k = max(3, int(0.015 * max(gray.shape))) | 1
    edges = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    cnts, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(edges)
    cv2.drawContours(filled, cnts, -1, 255, cv2.FILLED)
    return (filled > 0).astype(np.uint8)


def _merged_contour_points(mask):
    """Components -> merge close fragments -> contour points of the biggest merged object."""
    n, lab, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    keep = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] >= MIN_FRAG * mask.size]
    if not keep:
        return None
    sub = np.isin(lab, keep)
    gap = max(1, int(MERGE_GAP * max(mask.shape)))
    grown = cv2.dilate(sub.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * gap + 1, 2 * gap + 1)))
    n2, lab2 = cv2.connectedComponents(grown, connectivity=8)
    areas = np.bincount(lab2[sub], minlength=n2)
    areas[0] = 0
    group = (sub & (lab2 == areas.argmax())).astype(np.uint8)
    cnts, _ = cv2.findContours(group, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    return np.vstack([c.reshape(-1, 2) for c in cnts]) if cnts else None


def _line_corners(pts, box):
    """4-line fit: fit a line to the contour points hugging each box side, intersect neighbours."""
    lines = []
    w, h = quad_dims(box)
    band = 0.04 * min(w, h)
    for i in range(4):
        a, b = box[i], box[(i + 1) % 4]
        edge = b - a
        length = float(np.linalg.norm(edge))
        u = edge / length
        n = np.array([-u[1], u[0]])
        rel = pts - a
        along, off = rel @ u, np.abs(rel @ n)
        sel = pts[(off <= band) & (along >= 0.1 * length) & (along <= 0.9 * length)]
        if len(sel) < 8:
            return None
        vx, vy, x0, y0 = cv2.fitLine(sel.astype(np.float32), cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
        lines.append((np.array([x0, y0]), np.array([vx, vy])))
    corners = []
    for i in range(4):
        (p, d), (q, e) = lines[i - 1], lines[i]
        m = np.array([[d[0], -e[0]], [d[1], -e[1]]])
        if abs(np.linalg.det(m)) < 1e-6:
            return None
        t = np.linalg.solve(m, q - p)
        corners.append(p + t[0] * d)
    return np.array(corners, np.float32)


def _corner_dev(q):
    worst = 0.0
    for i in range(4):
        a, b = q[i - 1] - q[i], q[(i + 1) % 4] - q[i]
        cosang = float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9))
        worst = max(worst, abs(np.degrees(np.arccos(np.clip(cosang, -1, 1))) - 90.0))
    return worst


def _geometry(pts):
    """Contour points -> (quad, rectangular, method)."""
    hull = cv2.convexHull(pts.astype(np.int32))
    rect = cv2.minAreaRect(hull)
    box = order_quad(cv2.boxPoints(rect))
    rect_area = max(rect[1][0] * rect[1][1], 1.0)
    if cv2.contourArea(hull) / rect_area < RECT_MIN:
        return box, False, "box"
    fitted = _line_corners(pts.astype(np.float32), box)
    if fitted is None:
        return box, True, "box"
    fitted = order_quad(fitted)
    w, h = quad_dims(box)
    if _corner_dev(fitted) > MAX_CORNER_DEV or np.abs(fitted - box).max() > 0.08 * min(w, h):
        return box, True, "box"  # a fitted line was dragged: the oriented box wins
    return fitted, True, "lines"


def _frame_filling(q, shape):
    h, w = shape[:2]
    x0, y0 = q.min(0)
    x1, y1 = q.max(0)
    return (x0 <= FRAME_EDGE * w and y0 <= FRAME_EDGE * h
            and x1 >= (1 - FRAME_EDGE) * w and y1 >= (1 - FRAME_EDGE) * h)


def _score(q, dist1, shape):
    """1 - bg_residual of a provisional work-res crop (outer ring), mild preference for size."""
    w, h = quad_dims(q)
    if min(w, h) < 8:
        return 0.0, False
    sw, sh = (300, int(300 * h / w)) if w >= h else (int(300 * w / h), 300)
    dst = np.array([[0, 0], [sw - 1, 0], [sw - 1, sh - 1], [0, sh - 1]], np.float32)
    crop = cv2.warpPerspective(dist1, cv2.getPerspectiveTransform(q, dst), (sw, sh))
    r = max(2, int(0.04 * min(sw, sh)))
    inner = np.zeros((sh, sw), bool)
    inner[r:-r, r:-r] = True
    residual = float((crop[~inner] < BG_NEAR).mean())
    area_frac = abs(cv2.contourArea(q)) / (shape[0] * shape[1])
    score = (1 - residual) * (0.6 + 0.4 * np.sqrt(min(area_frac, 1.0)))
    frame = _frame_filling(q, shape)
    return float(score * (FRAME_DEMOTE if frame else 1.0)), frame


def plausible(long_, short, scan_scale=1.0):
    return (LONG_RANGE[0] * scan_scale <= long_ <= LONG_RANGE[1] * scan_scale
            and SHORT_RANGE[0] * scan_scale <= short <= SHORT_RANGE[1] * scan_scale)


def refine(img, scan_scale=1.0):
    """Return {"quad", "method", "rectangular", "score", "long_px", "short_px", "aspect_snapped"}
    in input pixels, or None when the caller should keep the band."""
    H, W = img.shape[:2]
    r = min(1.0, WORK_LONG / max(H, W))
    work = cv2.resize(img, None, fx=r, fy=r, interpolation=cv2.INTER_AREA) if r < 1 else img
    lab = cv2.cvtColor(work, cv2.COLOR_BGR2LAB).astype(np.float32)
    bg = _border_color(lab)
    dist1 = _lab_distance(lab, bg, 1.0)
    masks = []
    for wl in (0.5, 1.0):
        masks.append(("lab%.1f" % wl, _lab_mask(_lab_distance(lab, bg, wl))))
    masks.append(("canny", _canny_mask(cv2.cvtColor(work, cv2.COLOR_BGR2GRAY))))

    band_ok = plausible(max(H, W), min(H, W), scan_scale)
    best = None
    for name, mask in masks:
        if mask is None:
            continue
        pts = _merged_contour_points(mask)
        if pts is None or len(pts) < 8:
            continue
        quad, rectangular, method = _geometry(pts)
        score, frame = _score(quad, dist1, work.shape)
        w, h = quad_dims(quad)
        aspect = max(w, h) / max(min(w, h), 1e-6)
        if frame or score < QC_SCORE or not QC_ASPECT[0] <= aspect <= QC_ASPECT[1]:
            continue
        full = quad / r
        fw, fh = quad_dims(full)
        if band_ok and not plausible(max(fw, fh), min(fw, fh), scan_scale):
            continue  # the band is already card-sized: a refine must land within card size too
        if best is None or score > best["score"]:
            ratio = min(fw, fh) / max(fw, fh)
            best = {"quad": [[round(float(x), 1), round(float(y), 1)] for x, y in full],
                    "method": f"{name}/{method}", "rectangular": rectangular, "score": round(score, 3),
                    "long_px": round(max(fw, fh), 1), "short_px": round(min(fw, fh), 1),
                    "aspect_snapped": abs(ratio / ASPECT - 1) <= ASPECT_TOL}
    return best


def warp_card(img, quad, snap=True):
    """Perspective-warp the quad upright as found (orientation is not decided here). When the
    quad is within tolerance of 2.5:3.5 the output is snapped to exactly that aspect."""
    q = order_quad(quad)
    w, h = quad_dims(q)
    if snap and abs(min(w, h) / max(w, h) / ASPECT - 1) <= ASPECT_TOL:
        w, h = (max(w, h), max(w, h) * ASPECT) if w >= h else (max(w, h) * ASPECT, max(w, h))
    w, h = max(1, round(w)), max(1, round(h))
    dst = np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], np.float32)
    return cv2.warpPerspective(img, cv2.getPerspectiveTransform(q, dst), (w, h), flags=cv2.INTER_CUBIC)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("image")
    ap.add_argument("-o", "--out", help="write the warped card here")
    ap.add_argument("--scan-scale", type=float, default=1.0)
    args = ap.parse_args(argv)
    img = cv2.imread(args.image, cv2.IMREAD_COLOR)
    if img is None:
        print(f"cannot read image: {args.image}", file=sys.stderr)
        return 2
    res = refine(img, args.scan_scale)
    if res and args.out:
        cv2.imwrite(args.out, warp_card(img, res["quad"]), [cv2.IMWRITE_JPEG_QUALITY, 95])
    json.dump({"quad": res["quad"] if res else None, **({k: v for k, v in res.items() if k != "quad"} if res else {})},
              sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
