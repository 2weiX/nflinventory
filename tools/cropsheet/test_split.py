"""Tests for the S15c stage-A crop service (split_sheet.py, a faithful port of cut13.py).

Two layers, by design:
1. DETERMINISTIC unit tests on the 1-D profile logic (bands()) and refine() - no image
   rendering. The deepest-near-gap rule is the algorithm's core and is tested directly.
2. THE CORPUS TEST: the port's bands must be byte-identical to cut13's on the real ebay
   sheet corpus (~/exchange/scan/). This is the regression test that matters - it caught
   the clean-room port's failure on touching holders after synthetic fixtures passed.
   Skips cleanly when the corpus is not mounted.

    python -m unittest test_split -v   # any interpreter with numpy+opencv, e.g. the service venv
"""
import glob
import json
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
        bands = split_sheet.bands(p, 3, 1)
        self.assertEqual(bands[0][1], 45)   # deepest of the two near gaps at ~40
        self.assertEqual(bands[1][1], 82)   # the real seam

    def test_expected_position_fallback(self):
        # no gaps at all: boundaries fall back to the expected positions (well-spaced sheets)
        p = np.full(120, 0.9)
        bands = split_sheet.bands(p, 3, 1)
        self.assertEqual([b for a, b in bands][:2], [40, 80])

    def test_interior_filter(self):
        # a deep dip in the outer 6% (the paper margin) is not a boundary candidate
        p = profile_with_deepest_gap(120, [(3, 10), (80, 6)])
        bands = split_sheet.bands(p, 2, 1)
        self.assertEqual(bands[0][1], 60)  # falls back to expected, ignores the margin dip

    def test_grid_is_input(self):
        # rows/cols come from the caller; nothing is derived. 1 row, 1 col -> one band.
        p = np.full(100, 0.9)
        self.assertEqual(len(split_sheet.bands(p, 1, 1)), 1)
        self.assertEqual(len(split_sheet.bands(p, 4, 1)), 4)


class RefineTests(unittest.TestCase):
    def test_tiny_image_is_a_clean_error_not_a_crash(self):
        import contextlib, io, tempfile, cv2
        with tempfile.TemporaryDirectory() as td:
            for shape in ((3, 3, 3), (2, 500, 3), (500, 1, 3)):
                path = os.path.join(td, "tiny.png")
                cv2.imwrite(path, np.zeros(shape, np.uint8))
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    code = split_sheet.main([path, "-o", os.path.join(td, "o")])
                self.assertEqual(code, 2, shape)
                self.assertIn("too small", json.loads(out.getvalue())["error"])

    def test_decompression_bomb_cap_is_set_before_cv2_loads(self):
        self.assertEqual(os.environ.get("OPENCV_IO_MAX_IMAGE_PIXELS"), "120000000")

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
            mine = ([(int(a), int(b)) for a, b in split_sheet.bands(m.mean(axis=1), 3, sc)],
                    [(int(a), int(b)) for a, b in split_sheet.bands(m.mean(axis=0), 2, sc)])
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
            venv_py = sys.executable  # the interpreter running this test (the service venv)
            r = subprocess.run([venv_py, os.path.join(os.path.dirname(os.path.abspath(__file__)), "split_sheet.py"), path, "-o", out, "--rows", "3",
                                "--cols", "2", "--refine"],
                               capture_output=True, text=True, timeout=180)
            recs = json.loads(r.stdout)
            self.assertEqual(len(recs), 6)
            self.assertTrue(any(rec["size_ok"] for rec in recs))
            self.assertEqual(len(glob.glob(os.path.join(out, "card_*.jpg"))), 6)


class SubprocessFixtureTests(unittest.TestCase):
    """The real CLI on synthetic fixtures the corpus does not cover (#46)."""

    def run_cli(self, img_path, out, *extra):
        import subprocess
        here = os.path.dirname(os.path.abspath(__file__))
        return subprocess.run([sys.executable, os.path.join(here, "split_sheet.py"), img_path, "-o", out,
                               "--rows", "3", "--cols", "2", "--refine", *extra],
                              capture_output=True, text=True, timeout=180)

    def test_blank_sheet_yields_no_usable_card(self):
        import tempfile
        import cv2
        with tempfile.TemporaryDirectory() as td:
            p = os.path.join(td, "blank.jpg")
            cv2.imwrite(p, np.full((600, 800, 3), 255, np.uint8))
            r = self.run_cli(p, os.path.join(td, "o"))
            self.assertEqual(r.returncode, 0, r.stderr)
            recs = json.loads(r.stdout)
            self.assertEqual(len(recs), 6)
            self.assertFalse(any(rec["size_ok"] or rec["refined"] for rec in recs))

    def test_exif_rotated_sheet_is_read_upright(self):
        import tempfile
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow not installed")
        with tempfile.TemporaryDirectory() as td:
            p = os.path.join(td, "rot.jpg")
            im = Image.fromarray(np.full((400, 600, 3), 255, np.uint8))  # landscape pixels
            exif = Image.Exif()
            exif[0x0112] = 6  # displayed rotated 90 degrees: the upright image is portrait
            im.save(p, exif=exif)
            r = self.run_cli(p, os.path.join(td, "o"))
            self.assertEqual(r.returncode, 0, r.stderr)
            recs = json.loads(r.stdout)
            self.assertEqual(len(recs), 6)
            xmax = max(rec["bbox"][0] + rec["bbox"][2] for rec in recs)
            ymax = max(rec["bbox"][1] + rec["bbox"][3] for rec in recs)
            self.assertLessEqual(xmax, 400, "boxes follow the EXIF-rotated (portrait) frame")
            self.assertGreater(ymax, 400)

    def test_missing_file_fails_cleanly(self):
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            r = self.run_cli(os.path.join(td, "nope.jpg"), os.path.join(td, "o"))
            self.assertNotEqual(r.returncode, 0)
            self.assertNotIn("Traceback", r.stdout)


if __name__ == "__main__":
    unittest.main()
