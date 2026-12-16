"""python3 -m unittest tools.test_checklist_sync (pure helpers; no database)."""
import unittest

from tools import checklist_sync as cs


class Sync(unittest.TestCase):
    def test_mapping(self):
        self.assertEqual(cs.cc_product_id("Midnight", 2026), "nfl_midnight_2026")
        self.assertEqual(cs.cc_product_id("Donruss Optic", 2025), "nfl_optic_2025")
        self.assertIsNone(cs.cc_product_id("Mystery", 2026))
        self.assertIsNone(cs.cc_product_id("Midnight", 2031))

    def test_rows_and_dedupe_and_match(self):
        v = [
            {"card_no": "017", "players": ["Some Player"], "parallel": "Base", "subset_code": None, "print_run": None, "rookie": True},
            {"card_no": "17", "players": "Some Player", "parallel": None, "print_run": None},
            {"card_no": "17", "players": "Some Player", "parallel": "Gold", "print_run": 50, "auto": True},
        ]
        rows = cs.checklist_rows(v, "2026toppsmidnight", "2026 Topps Midnight")
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[1]["serial_to"], 50)
        self.assertTrue(rows[0]["is_rookie"])
        hit, miss = cs.match_cards([{"card_number": "17", "player_names": "Some Player"}, {"card_number": "9", "player_names": "X"}], rows)
        self.assertEqual((hit, len(miss)), (1, 1))
        self.assertEqual(cs.set_label(2026, "Topps", "Midnight"), "2026 Topps Midnight")


if __name__ == "__main__":
    unittest.main()
