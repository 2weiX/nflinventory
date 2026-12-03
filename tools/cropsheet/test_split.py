"""Synthetic tests for the S15c stage-A/B crop service. No real scans needed.

Sheets are rendered at SCALE=0.25 of the reference scan resolution (cards ~600x425 px instead
of ~2400x1700), and the splitter is told so via scan_scale. Paper is light, holders are darker
than paper (the documented mask is local background division: pale-on-paper), cards carry a
coloured border.

    .venv/bin/python -m unittest test_split -v
"""
import unittest

import cv2
import numpy as np

import refine_card
import split_sheet

SCALE = 0.25
PAPER = 245
GAP = 5  # touching toploaders: a seam this thin is all that separates them


def sheet(w, h):
    return np.full((h, w, 3), PAPER, np.uint8)


def holder(img, x, y, w, h, color=(40, 90, 200), dip=None):
    """A toploader (darker than paper) with an off-white card and a coloured border inside."""
    cv2.rectangle(img, (x, y), (x + w - 1, y + h - 1), (205, 205, 205), -1)
    cv2.rectangle(img, (x + 8, y + 8), (x + w - 9, y + h - 9), (238, 238, 238), -1)
    cv2.rectangle(img, (x + 8, y + 8), (x + w - 9, y + h - 9), color, 12)
    if dip is not None:  # a light stripe over 30% of the width: a shallow dip inside the design
        dy = y + dip
        cv2.rectangle(img, (x + 8, dy), (x + 8 + int(0.3 * w), dy + 18), (PAPER, PAPER, PAPER), -1)
    return (x, y, w, h)


def iou(a, b):
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    iw = max(0, min(ax + aw, bx + bw) - max(ax, bx))
    ih = max(0, min(ay + ah, by + bh) - max(ay, by))
    inter = iw * ih
    return inter / (aw * ah + bw * bh - inter)


def contains(outer, inner, slack=2):
    ox, oy, ow, oh = outer
    ix, iy, iw, ih = inner
    return ox <= ix + slack and oy <= iy + slack and ox + ow >= ix + iw - slack and oy + oh >= iy + ih - slack


class SplitTests(unittest.TestCase):
    def assert_recovers(self, truth, found, min_iou=0.8):
        self.assertEqual(len(found), len(truth), [f["bbox"] for f in found])
        for t in truth:
            best = max(found, key=lambda f: iou(t, f["bbox"]))
            self.assertGreaterEqual(iou(t, best["bbox"]), min_iou, (t, best["bbox"]))
            self.assertTrue(contains(best["bbox"], t), (t, best["bbox"]))

    def test_grid_2x3(self):
        cw, ch, m = 611, 441, 70
        img = sheet(2 * (cw + GAP) + 2 * m - GAP, 3 * (ch + GAP) + 2 * m - GAP)
        truth = [holder(img, m + c * (cw + GAP), m + r * (ch + GAP), cw, ch)
                 for c in range(2) for r in range(3)]
        found = split_sheet.split_sheet(img, scan_scale=SCALE)
        self.assert_recovers(truth, found)
        for f in found:
            self.assertTrue(f["size_ok"], f)
            self.assertFalse(f["widened"])
            self.assertEqual(f["work_scale"], 1.0)

    def test_staggered_3_plus_2(self):
        cw, ch, m = 611, 441, 70
        img = sheet(2 * (cw + GAP) + 2 * m - GAP, 3 * (ch + GAP) + 2 * m - GAP)
        truth = [holder(img, m, m + r * (ch + GAP), cw, ch) for r in range(3)]
        truth += [holder(img, m + cw + GAP, m + 111, cw, ch), holder(img, m + cw + GAP, m + 111 + 780, cw, ch)]
        found = split_sheet.split_sheet(img, scan_scale=SCALE)
        self.assert_recovers(truth, found)
        self.assertEqual([(f["col"], f["row"]) for f in found], [(0, 0), (0, 1), (0, 2), (1, 0), (1, 1)])

    def test_right_item_spans_both_left_rows(self):
        cw, ch, m = 611, 441, 70
        img = sheet(2 * (cw + GAP) + 2 * m - GAP, 2 * (ch + GAP) + 2 * m - GAP)
        truth = [holder(img, m, m, cw, ch), holder(img, m, m + ch + GAP, cw, ch),
                 holder(img, m + cw + GAP, m, cw, 2 * ch + GAP)]
        found = split_sheet.split_sheet(img, scan_scale=SCALE)
        self.assert_recovers(truth, found)
        spanning = max(found, key=lambda f: f["bbox"][3])
        self.assertFalse(spanning["size_ok"])  # taller than any card: keep the band, do not refine

    def test_single_card(self):
        img = sheet(900, 700)
        truth = [holder(img, 140, 110, 611, 441)]
        self.assert_recovers(truth, split_sheet.split_sheet(img, scan_scale=SCALE))

    def test_deepest_gap_beats_nearest_dip(self):
        # Uneven pitch (the doc's sheet 8): the expected-thirds line lands inside card B's design,
        # where a shallow dip (depth 0.3) sits exactly on it and the real seam (depth 1.0) is ~60 px
        # away. Depth must win over nearness.
        m, w = 70, 611
        heights = [390, 500, 453]
        ys = [m, m + 390 + GAP, m + 390 + GAP + 500 + GAP]
        img = sheet(w + 2 * m, ys[-1] + heights[-1] + m)
        expect1 = m + (sum(heights) + 2 * GAP) / 3
        holder(img, m, ys[0], w, heights[0])
        holder(img, m, ys[1], w, heights[1], dip=int(expect1 - ys[1]) - 9)
        holder(img, m, ys[2], w, heights[2])
        truth = [(m, y, w, h) for y, h in zip(ys, heights)]
        found = split_sheet.split_sheet(img, scan_scale=SCALE)
        self.assert_recovers(truth, found)

    def test_size_guard_widens_small_band(self):
        m = 100
        img = sheet(2 * 400 + 2 * m + GAP, 2 * 290 + 2 * m + GAP)
        truth = [holder(img, m + c * (400 + GAP), m + r * (290 + GAP), 400, 290)
                 for c in range(2) for r in range(2)]
        found = split_sheet.split_sheet(img, scan_scale=SCALE)
        self.assertEqual(len(found), 4)
        for f in found:
            self.assertTrue(f["widened"], f)
            self.assertGreaterEqual(f["long_px"], 0.9 * split_sheet.WIDEN_TO * SCALE)
        for t in truth:  # widened bands overlap neighbours but never clip their card
            self.assertTrue(any(contains(f["bbox"], t) for f in found))

    def test_size_guard_unit(self):
        bbox, widened, ok = split_sheet.size_guard([2000, 2000, 400, 290], 5000, 5000, scan_scale=1.0)
        self.assertTrue(widened)
        self.assertGreaterEqual(max(bbox[2:]), split_sheet.WIDEN_TO - 2)
        self.assertEqual(split_sheet.size_guard([0, 0, 2400, 1700], 3000, 3000)[1:], (False, True))
        self.assertEqual(split_sheet.size_guard([0, 0, 2400, 2400], 3000, 3000)[1:], (False, False))
        self.assertEqual(split_sheet.size_guard([0, 0, 3000, 1700], 4000, 4000)[1:], (False, False))

    def test_blank_sheet(self):
        self.assertEqual(split_sheet.split_sheet(sheet(800, 800), scan_scale=SCALE), [])


def tilted_card(angle, cx=325, cy=235, w=595, h=425, size=(650, 470)):
    img = sheet(*size)
    rot = cv2.getRotationMatrix2D((cx, cy), angle, 1.0)
    quad = np.array([[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2],
                     [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]], np.float32)
    quad = cv2.transform(quad[None], rot)[0]
    cv2.fillConvexPoly(img, quad.astype(np.int32), (238, 238, 238), cv2.LINE_AA)
    inner = cv2.transform(np.array([[[cx - w / 2 + 14, cy - h / 2 + 14], [cx + w / 2 - 14, cy - h / 2 + 14],
                                     [cx + w / 2 - 14, cy + h / 2 - 14], [cx - w / 2 + 14, cy + h / 2 - 14]]], np.float32), rot)[0]
    cv2.polylines(img, [inner.astype(np.int32)], True, (40, 90, 200), 12, cv2.LINE_AA)
    cv2.polylines(img, [quad.astype(np.int32)], True, (205, 205, 205), 5, cv2.LINE_AA)
    return img, quad


class RefineTests(unittest.TestCase):
    def test_tilted_card_corners(self):
        img, quad = tilted_card(4.0)
        res = refine_card.refine(img, scan_scale=SCALE)
        self.assertIsNotNone(res)
        got = refine_card.order_quad(res["quad"])
        want = refine_card.order_quad(quad)
        self.assertLess(np.linalg.norm(got - want, axis=1).max(), 8.0, (got, want))
        self.assertTrue(res["rectangular"])
        self.assertTrue(res["aspect_snapped"])
        warped = refine_card.warp_card(img, res["quad"])
        self.assertAlmostEqual(min(warped.shape[:2]) / max(warped.shape[:2]), 2.5 / 3.5, places=2)

    def test_untilted_card_in_card_sized_band_lands_within_size(self):
        img, _ = tilted_card(0.0)
        res = refine_card.refine(img, scan_scale=SCALE)
        self.assertTrue(refine_card.plausible(res["long_px"], res["short_px"], SCALE), res)

    def test_implausible_refine_is_rejected_when_band_is_card_sized(self):
        # a band within card size whose only object is a small inner shape must not refine to it
        img = sheet(650, 470)
        cv2.rectangle(img, (230, 160), (420, 300), (40, 90, 200), 10)  # ~190x140: a text block
        self.assertIsNone(refine_card.refine(img, scan_scale=SCALE))

    def test_blank_band_is_null(self):
        self.assertIsNone(refine_card.refine(sheet(650, 470), scan_scale=SCALE))

    def test_frame_filling_is_demoted_and_never_passes(self):
        shape = (470, 650)
        full = np.array([[2, 2], [647, 2], [647, 467], [2, 467]], np.float32)
        inner = np.array([[30, 30], [620, 30], [620, 440], [30, 440]], np.float32)
        dist = np.full(shape, 40.0, np.float32)  # all non-background, so residual is 0 for both
        s_full, frame_full = refine_card._score(full, dist, shape)
        s_inner, frame_inner = refine_card._score(inner, dist, shape)
        self.assertTrue(frame_full)
        self.assertFalse(frame_inner)
        self.assertLess(s_full, refine_card.QC_SCORE)  # x0.4 demotion drops it below QC
        self.assertGreater(s_inner, refine_card.QC_SCORE)

    def test_bitten_corner_keeps_other_corners(self):
        img, quad = tilted_card(0.0)
        cv2.fillConvexPoly(img, np.array([[580, 15], [645, 15], [645, 90]], np.int32), (PAPER,) * 3)
        res = refine_card.refine(img, scan_scale=SCALE)
        self.assertIsNotNone(res)
        got, want = refine_card.order_quad(res["quad"]), refine_card.order_quad(quad)
        for i in (0, 2, 3):  # TR was bitten away; the rest must still land on the card (the printed border, ~7 px in, is acceptable)
            self.assertLess(np.linalg.norm(got[i] - want[i]), 14.0, (got, want))

    def test_cli_refine_writes_crops_and_flags(self):
        import json, subprocess, sys, tempfile, os
        cw, ch, m = 611, 441, 70
        img = sheet(2 * (cw + GAP) + 2 * m - GAP, 3 * (ch + GAP) + 2 * m - GAP)
        for c in range(2):
            for r in range(3):
                holder(img, m + c * (cw + GAP), m + r * (ch + GAP), cw, ch)
        with tempfile.TemporaryDirectory() as d:
            src, out = os.path.join(d, "s.jpg"), os.path.join(d, "o")
            cv2.imwrite(src, img)
            here = os.path.dirname(os.path.abspath(__file__))
            r = subprocess.run([sys.executable, os.path.join(here, "split_sheet.py"), src, "-o", out,
                                "--scan-scale", str(SCALE), "--refine", "--max-edge", "300"],
                               capture_output=True, text=True, check=True)
            cards = json.loads(r.stdout)
            self.assertEqual(len(cards), 6)
            for i, c in enumerate(cards, 1):
                self.assertIn("refined", c)
                if c["refined"]:
                    self.assertEqual(len(c["quad"]), 4)
                crop = cv2.imread(os.path.join(out, f"card_{i:02d}.jpg"))
                self.assertLessEqual(max(crop.shape[:2]), 300)


if __name__ == "__main__":
    unittest.main()
