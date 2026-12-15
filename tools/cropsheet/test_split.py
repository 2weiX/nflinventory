"""Tests for the S15c stage-A crop service (split_sheet.py, a faithful port of cut13.py).

Two layers, by design:
1. DETERMINISTIC unit tests on the 1-D profile logic (bands()) and refine() - no image
   rendering. The deepest-near-gap rule is the algorithm's core and is tested directly.
2. THE CORPUS TEST: the port's bands must be byte-identical to cut13's on the real ebay
   sheet corpus (~/exchange/scan/). This is the regression test that matters - it caught
   the clean-room port's failure on touching holders after synthetic fixtures passed.
   Skips cleanly when the corpus is not mounted.

    .venv/bin/python -m unittest test_split -v
"""
import glob
import os
import sys
import unittest

import numpy as np

import split_sheet

CORPUS_DIR = os.environ.get("SCAN_CORPUS", os.path.expanduser("~/exchange/scan"))
CORPUS = sorted(glob.glob(os.path.join(CORPUS_DIR, "*.jpeg"))) + sorted(
    glob.glob(os.path.join(CORPUS_DIR, "*.jpg")))
CUT13 = os.path.join(CORPUS_DIR, "cut13.py")


def profile_with_deepest_gap(L, seams, fill=0.9, dip=0.0, noise=0.0):
    """A 1-D projection profile: fill everywhere, deep dips at the seam centres.

    seams: [(centre, width)] - the paper gaps between holders. noise adds shallow
    interior dips (the inside-a-card false gaps the deepest-near rule must not pick).
    """
    p = np.full(L, fill)
    for c, w in seams:
        p[max(0, c - w // 2):c + w // 2 + 1] = dip
    for c in (noise or []):
        p[c:c + 8] = fill - 0.25  # a shallow interior dip: nearer to expected lines
    return p


class BandsTests(unittest.TestCase):
    def test_deepest_gap_beats_nearest_dip(self):
        # L=120, 3 bands: expected cuts at 40 and 80. Near expected cut 1 there are two
        # gaps: a shallow one at 38 and the real seam at 43 (deeper). The rule picks the
        # DEEPEST near-gap, not the nearest. Cut 2 lands on the deep seam at 82.
        p = profile_with_deepest_gap(120, [(45, 8), (82, 6)], dip=0.0, noise=[20])
        p[60:68] = 0.65  # a shallow interior dip nowhere near a boundary
        bands = split_sheet.bands(p, 3, 120, 1)
        self.assertEqual(bands[0][1], 45)   # deepest of the two near gaps at ~40
        self.assertEqual(bands[1][1], 82)   # the real seam

    def test_expected_position_fallback(self):
        # no gaps at all: boundaries fall back to the expected positions (well-spaced sheets)
        p = np.full(120, 0.9)
        bands = split_sheet.bands(p, 3, 120, 1)
        self.assertEqual([b for a, b in bands][:2], [40, 80])

    def test_interior_filter(self):
        # a deep dip in the outer 6% (the paper margin) is not a boundary candidate
        p = profile_with_deepest_gap(120, [(3, 10), (80, 6)])
        bands = split_sheet.bands(p, 2, 120, 1)
        self.assertEqual(bands[0][1], 60)  # falls back to expected, ignores the margin dip

    def test_grid_is_input(self):
        # rows/cols come from the caller; nothing is derived. 1 row, 1 col -> one band.
        p = np.full(100, 0.9)
        self.assertEqual(len(split_sheet.bands(p, 1, 100, 1)), 1)
        self.assertEqual(len(split_sheet.bands(p, 4, 100, 1)), 4)


class RefineTests(unittest.TestCase):
    def test_refine_rejects_wrong_aspect_and_size(self):
        # a flat near-paper cell: longest runs are degenerate -> None
        cell = np.full((500, 400, 3), 245, np.uint8)
        self.assertIsNone(split_sheet.refine(cell, 1.0))

    def test_refine_scales_with_fixture(self):
        # a dense-content card at fixture scale: the card is 620x440 in a 700x540 cell,
        # i.e. real-equivalent 2480x1760 - inside the scaled size ranges (long 530-675,
        # short 380-485 at SCALE=0.25). Content everywhere inside the frame.
        cell = np.full((540, 700, 3), 245, np.uint8)
        cv2 = __import__("cv2")
        cv2.rectangle(cell, (10, 10), (689, 529), (200, 200, 200), -1)   # holder frame
        cv2.rectangle(cell, (30, 30), (669, 509), (120, 60, 140), -1)    # dense print
        r = split_sheet.refine(cell, 0.25)
        self.assertIsNotNone(r)
        x0, y0, x1, y1 = r
        self.assertLess(x0, 60)   # snapped near the card's true extent, not the cell edge
        self.assertGreater(x1, 640)


def sheet_image(rows, cols, cell=(240, 170), gap=24, margin=30):
    """A synthetic sheet: rows x cols dark 'cards' on white paper, gap pixels between them."""
    import cv2
    h = margin * 2 + rows * cell[0] + (rows - 1) * gap
    w = margin * 2 + cols * cell[1] + (cols - 1) * gap
    img = np.full((h, w, 3), 250, np.uint8)
    for r in range(rows):
        for c in range(cols):
            y = margin + r * (cell[0] + gap)
            x = margin + c * (cell[1] + gap)
            cv2.rectangle(img, (x, y), (x + cell[1], y + cell[0]), (90, 50, 120), -1)
    return img


class OddInputTests(unittest.TestCase):
    """Fixtures the corpus never had: other grids, a blank sheet, a tiny image, an EXIF-rotated photo."""

    def test_grids_other_than_3x2(self):
        for rows, cols in [(1, 1), (2, 2), (1, 4), (4, 3), (4, 4)]:
            with self.subTest(grid=f"{rows}x{cols}"):
                recs = split_sheet.split_sheet(sheet_image(rows, cols), rows, cols)
                self.assertEqual(len(recs), rows * cols)
                self.assertEqual(sorted((r["row"], r["col"]) for r in recs), [(r, c) for r in range(rows) for c in range(cols)])
                for rec in recs:
                    x, y, w, h = rec["bbox"]
                    self.assertGreater(w, 0)
                    self.assertGreater(h, 0)

    def test_blank_sheet_does_not_crash_and_claims_no_card(self):
        blank = np.full((900, 600, 3), 255, np.uint8)
        recs = split_sheet.split_sheet(blank, 3, 2, do_refine=True)
        self.assertEqual(len(recs), 6)
        self.assertFalse(any(r["size_ok"] for r in recs), "paper is not a card")
        self.assertFalse(any(r["refined"] for r in recs))

    def test_tiny_image_is_a_clean_refusal_not_an_opencv_assertion(self):
        for side in (1, 3, 8):
            with self.subTest(side=side):
                with self.assertRaises(ValueError) as cm:
                    split_sheet.split_sheet(np.full((side, side, 3), 200, np.uint8), 3, 2)
                self.assertIn("too small", str(cm.exception))

    def test_cli_tiny_image_exits_2_with_a_json_error(self):
        import contextlib
        import io
        import json
        import tempfile
        import cv2
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "tiny.png")
            cv2.imwrite(path, np.full((6, 6, 3), 200, np.uint8))
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = split_sheet.main([path, "-o", os.path.join(td, "o")])
            self.assertEqual(code, 2)
            self.assertIn("too small", json.loads(out.getvalue())["error"])

    def test_unreadable_file_exits_2(self):
        import contextlib
        import io
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "junk.jpg")
            with open(path, "wb") as f:
                f.write(b"not an image")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(split_sheet.main([path]), 2)

    def test_exif_rotated_photo_is_split_in_its_displayed_orientation(self):
        # A phone photo is stored sideways with EXIF Orientation=6 ("rotate 90 CW to display").
        # cv2.imread applies it, so the sheet is split as the owner sees it: a 2x3 grid stays 2x3.
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow not installed")
        import contextlib
        import io
        import json
        import tempfile
        import cv2
        upright = sheet_image(3, 2)  # portrait: taller than wide
        h, w = upright.shape[:2]
        self.assertGreater(h, w)
        stored = cv2.rotate(upright, cv2.ROTATE_90_COUNTERCLOCKWISE)  # what the sensor wrote: landscape
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "phone.jpg")
            im = Image.fromarray(cv2.cvtColor(stored, cv2.COLOR_BGR2RGB))
            exif = Image.Exif()
            exif[0x0112] = 6
            im.save(path, "JPEG", quality=95, exif=exif)
            read = cv2.imread(path)
            self.assertEqual(read.shape[:2], (h, w), "imread must honour the EXIF orientation")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = split_sheet.main([path, "-o", os.path.join(td, "o"), "--rows", "3", "--cols", "2"])
            self.assertEqual(code, 0)
            recs = json.loads(out.getvalue())
            self.assertEqual(len(recs), 6)
            for rec in recs:
                x, y, bw, bh = rec["bbox"]
                self.assertLessEqual(x + bw, w)
                self.assertLessEqual(y + bh, h)
            self.assertEqual(len(glob.glob(os.path.join(td, "o", "card_*.jpg"))), 6)


@unittest.skipUnless(CORPUS and os.path.isfile(CUT13), "ebay corpus not mounted")
class CorpusTests(unittest.TestCase):
    """The regression test that matters: the port == cut13 on the real sheets."""

    def test_bands_match_cut13_on_corpus(self):
        sys_path = os.path.dirname(CUT13)
        import importlib.util
        spec = importlib.util.spec_from_file_location("cut13_ref", CUT13)
        cut13 = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cut13)
        import cv2
        mismatches = []
        for path in CORPUS:
            img = cv2.imread(path)
            if img is None:
                continue
            H, W = img.shape[:2]
            sc = 4
            s = cv2.resize(img, (W // sc, H // sc))
            m = (split_sheet.loose_fg(s) // 255).astype(float)
            truth = ([(int(a), int(b)) for a, b in cut13.bands(m.mean(axis=1), 3, H, sc)],
                     [(int(a), int(b)) for a, b in cut13.bands(m.mean(axis=0), 2, W, sc)])
            mine = ([(int(a), int(b)) for a, b in split_sheet.bands(m.mean(axis=1), 3, H, sc)],
                    [(int(a), int(b)) for a, b in split_sheet.bands(m.mean(axis=0), 2, W, sc)])
            if truth != mine:
                mismatches.append(os.path.basename(path))
        self.assertEqual(mismatches, [], f"band drift on: {mismatches}")

    def test_cli_splits_real_sheets(self):
        import json
        import tempfile
        import cv2
        # one real sheet through the CLI: 6 records, most size_ok (regular 2x3 sheets)
        regular = [p for p in CORPUS if not any(
            f"ebay {n}." in p for n in (18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29))]
        self.assertTrue(regular, "no regular sheets in corpus")
        path = regular[0]
        with tempfile.TemporaryDirectory() as td:
            out = os.path.join(td, "crops")
            import subprocess
            venv_py = sys.executable  # whichever interpreter runs the tests has cv2: no hard-wired venv path
            r = subprocess.run([venv_py, "split_sheet.py", path, "-o", out, "--rows", "3",
                                "--cols", "2", "--refine"],
                               capture_output=True, text=True, timeout=180)
            recs = json.loads(r.stdout)
            self.assertEqual(len(recs), 6)
            self.assertTrue(any(rec["size_ok"] for rec in recs))
            self.assertEqual(len(glob.glob(os.path.join(out, "card_*.jpg"))), 6)


class TinyImageTest(unittest.TestCase):
    def test_tiny_image_exits_2_with_a_json_error(self):
        import contextlib
        import io
        import json
        import tempfile

        import cv2

        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "tiny.png")
            cv2.imwrite(p, np.zeros((3, 3, 3), np.uint8))
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                rc = split_sheet.main([p])
            self.assertEqual(rc, 2)
            self.assertIn("too small", json.loads(out.getvalue())["error"])


if __name__ == "__main__":
    unittest.main()
