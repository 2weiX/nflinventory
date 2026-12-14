import { test } from "node:test";
import assert from "node:assert/strict";
import { slimSheetForPair } from "./sheetPairing.ts";
type SheetScanResult = { sheet: boolean; cards: Array<Record<string, unknown>>; skipped: number; mode?: string; dpi?: number; width?: number; height?: number };

/** A geometry reply as the harness sends it: six cards, each with a fat crop image,
 * the measured box, the OCR words the pairer needs. */
function geometrySheet(crops: number, imageKb: number): SheetScanResult {
  const fat = "A".repeat(imageKb * 1024);
  return {
    sheet: true,
    skipped: 0,
    mode: "geometry",
    dpi: 600,
    width: 4960,
    height: 7016,
    cards: Array.from({ length: crops }, (_, i) => ({
      index: i + 1,
      bbox: [0, 0, 100, 200],
      image_b64: fat,
      media_type: "image/jpeg" as const,
      box: { cx: 100 + i, cy: 200, w: 300, h: 450, angle: 0, score: 0.9 },
      words: [["2026"], ["Topps"], ["Chrome"]],
      chars: [12, 345, 6, 7],
      ocr_deep: null,
      flags: [],
    })),
  } as unknown as SheetScanResult;
}

test("slimSheetForPair drops the crop images and keeps what pair_sheets reads", () => {
  const sheet = geometrySheet(6, 500);
  const slim = slimSheetForPair(sheet) as { cards: Record<string, unknown>[]; dpi?: number; width?: number; height?: number; mode?: string };
  assert.equal(slim.cards.length, 6);          // order and count preserved (the tool pairs by position)
  assert.equal(slim.dpi, 600);
  assert.equal(slim.width, 4960);
  assert.equal(slim.mode, "geometry");
  for (const [i, c] of slim.cards.entries()) {
    assert.equal(c.index, i + 1);
    assert.ok(c.box);                          // the measured box rides along
    assert.deepEqual(c.words, [["2026"], ["Topps"], ["Chrome"]]);
    assert.deepEqual(c.chars, [12, 345, 6, 7]);
    assert.ok(!("image_b64" in c), "the crop image must not ride in the pair body");
    assert.ok(!("media_type" in c));
    assert.ok(!("bbox" in c));
  }
});

test("two slimmed sheets stay far under the request cap where the whole replies did not", () => {
  // six 500 KB crops per sheet: the raw replies are ~3 MB each, ~6 MB together -
  // over the ~4.5 MB edge cap that killed the owner's pair request in production
  const a = geometrySheet(6, 500), b = geometrySheet(6, 500);
  const raw = JSON.stringify({ pair: { sheet_a: a, sheet_b: b } }).length;
  const slim = JSON.stringify({ pair: { sheet_a: slimSheetForPair(a), sheet_b: slimSheetForPair(b) } }).length;
  assert.ok(raw > 4_500_000, `the reproduction must be over the cap (got ${raw})`);
  assert.ok(slim < 100_000, `the slimmed body must be tiny (got ${slim})`);
});

test("a sheet whose cards carry reader results instead of boxes slims too (no throw)", () => {
  const sheet = {
    sheet: true as const, skipped: 0, mode: "auto",
    cards: [{ index: 1, image_b64: "x", media_type: "image/jpeg" as const, result: { candidate: { player_names: "X" }, provider: "cli", model: "m" } }],
  } as unknown as SheetScanResult;
  const slim = slimSheetForPair(sheet) as { cards: Record<string, unknown>[] };
  assert.equal(slim.cards.length, 1);
  assert.ok(!("image_b64" in slim.cards[0]));
  assert.ok(!("result" in slim.cards[0]));
});
