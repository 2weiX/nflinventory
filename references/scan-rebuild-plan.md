

## Reference: card-scan-splitter (the owner's working skill, added 16 Dec)

The owner's Claude Cowork splits the exact same scans perfectly with this skill:
`references/card-scan-splitter/` (SKILL.md = the full algorithm spec, scripts/ = a tested
reference program, tests/golden_manifest.json = the expected result for the owner's 34 sample
scans; the scans themselves are not in the repo - they are the owner's folder `session 1`).

**Since 17 Dec the procedure to follow is `docs/scan-replication-guide.md`:** run
`scripts/split_pair.py` unchanged, once for each pair of sheets. It replaces the list below
as the instruction; the list stays as background. What the app's scan flow must adopt from it
(the differences that make it work where the app's LLM-only pairing fails):

1. Pairing is LAYOUT-first, not name-first: matched card CENTRES in the two scans
   (three relations: same / mirror_lr / mirror_tb, Hungarian assignment), then TEXT
   EVIDENCE picks the relation (unique identifying words on the back vs the front).
2. Front/back decision by text amount (the scan with more OCR text is the back),
   never by file order.
3. Orientation by OCR votes (4 rotations, letters), then the flip rule (r = (kf + kb) mod 4
   learned from sure cards), with explicit flags when not sure.
4. Known-size rectangle fit finds the CARD inside holders; the crop is the card, not the holder.

The app keeps the LLM reader for the fields; the pairing and the orientation must come from
this geometry+OCR layer. The scan page's rotate buttons are the manual fallback for flagged
cards, exactly as the skill's review screen prescribes.
