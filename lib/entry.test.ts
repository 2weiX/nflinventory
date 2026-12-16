import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePaste, parseSetLabel, resolveRow, summarize, cardFromResolution, cardKey, type CacheRow } from "./entry.ts";

const c = (id: string, card_no: string, parallel: string | null, extra: Partial<CacheRow> = {}): CacheRow => ({
  id, set_key: "2026toppsflagship", set_label: "2026 Topps Flagship", card_no, player_names: "P" + card_no,
  team: null, subset: null, parallel, serial_to: null, is_rookie: false, is_auto: false, is_patch: false,
  checklist_date: "2026-11-01", ...extra,
});
const cache = [
  c("1", "35", null), c("2", "35", "Gold", { serial_to: 50 }), c("3", "35", "Red Refractor"), c("4", "35", "Blue Refractor"),
  c("5", "7", "Green"),
];

test("parsePaste handles TSV, CSV, header and CRLF", () => {
  assert.deepEqual(parsePaste("Set\tCard #\tParallel\r\n2026 Topps Flagship\t35\tGold\r\n\r\nX\t1\t"), [
    { set: "2026 Topps Flagship", cardNo: "35", hint: "Gold" },
    { set: "X", cardNo: "1", hint: "" },
  ]);
  assert.deepEqual(parsePaste("A,1,Gold\nB,2"), [
    { set: "A", cardNo: "1", hint: "Gold" },
    { set: "B", cardNo: "2", hint: "" },
  ]);
});

test("exact, base, ambiguous, unverified", () => {
  const r = (cardNo: string, hint: string, set = "2026 Topps Flagship") => resolveRow({ set, cardNo, hint }, cache);
  const gold = r("035", "gold");
  assert.equal(gold.kind === "matched" && gold.match.id, "2");
  const base = r("#35", "");
  assert.equal(base.kind === "matched" && base.match.id, "1");
  const amb = r("35", "refractor");
  assert.equal(amb.kind === "review" && amb.candidates.length, 2);
  assert.equal(r("7", "").kind, "matched"); // single candidate, no hint
  assert.deepEqual(r("99", ""), { kind: "unverified", row: { set: "2026 Topps Flagship", cardNo: "99", hint: "" }, reason: "no_card" });
  assert.equal(r("35", "silver").kind === "unverified" && (r("35", "silver") as { reason: string }).reason, "no_hint_match");
  assert.equal(r("35", "", "Nope Set").kind === "unverified" && (r("35", "", "Nope Set") as { reason: string }).reason, "no_set");
});

test("summarize and card payloads", () => {
  const res = [resolveRow({ set: "2026 Topps Flagship", cardNo: "35", hint: "gold" }, cache),
    resolveRow({ set: "2026 Topps Flagship", cardNo: "35", hint: "refractor" }, cache),
    resolveRow({ set: "zzz", cardNo: "1", hint: "" }, cache)];
  assert.deepEqual(summarize(res), { created: 2, matched: 1, review: 1, unverified: 1 });
  assert.equal(cardFromResolution(res[0]).serial_to, 50);
  assert.equal(cardFromResolution(res[2]).unverified, true);
});

test("parseSetLabel: year and brand from the label, null where unclear", () => {
  assert.deepEqual(parseSetLabel("2026 Topps Flagship"), { year: 2026, brand: "Topps" });
  assert.deepEqual(parseSetLabel("2025 Panini Donruss Optic"), { year: 2025, brand: "Panini" });
  assert.deepEqual(parseSetLabel("1990 Upper Deck"), { year: 1990, brand: "Upper Deck" });
  assert.deepEqual(parseSetLabel("Chrome Update"), { year: null, brand: null });
  assert.deepEqual(parseSetLabel("20265 Topps"), { year: null, brand: "Topps" });
});

test("cardFromResolution carries year and brand (cache columns, else parsed) and keeps the scan's flags", () => {
  const row = { set: "2026 Topps Flagship", cardNo: "35", hint: "" };
  const withCols = cardFromResolution({ kind: "matched", row, match: c("9", "35", null, { year: 2026, brand: "Topps" }) });
  assert.equal(withCols.year, 2026);
  assert.equal(withCols.brand, "Topps");
  const parsed = cardFromResolution({ kind: "matched", row, match: c("9", "35", null) });
  assert.equal(parsed.year, 2026);
  assert.equal(parsed.brand, "Topps");
  assert.equal(parsed.is_rookie, false);
  const scanned = cardFromResolution({ kind: "matched", row, match: c("9", "35", null) }, undefined, { is_rookie: true, is_auto: true });
  assert.deepEqual([scanned.is_rookie, scanned.is_auto, scanned.is_patch], [true, true, false]);
  const cacheYes = cardFromResolution({ kind: "matched", row, match: c("9", "35", null, { is_patch: true }) }, undefined, { is_patch: false });
  assert.equal(cacheYes.is_patch, true); // the cache's yes is not overruled by a scan's no
});

test("cardKey: 007, #7 and 7 share one key (what checklist_cache.card_key stores)", () => {
  assert.equal(new Set(["007", "#7", " 7 ", "7"].map(cardKey)).size, 1);
  assert.equal(cardKey("T-07"), "t-07");
  assert.equal(cardKey("0"), "0");
});

test("resolveRow: an empty or punctuation-only set is unverified no_set, never a match against an empty key", () => {
  for (const set of ["", "   ", "!!!", "-/."]) {
    assert.deepEqual(resolveRow({ set, cardNo: "35", hint: "" }, cache), { kind: "unverified", row: { set, cardNo: "35", hint: "" }, reason: "no_set" }, JSON.stringify(set));
  }
  assert.equal((resolveRow({ set: "2026 Topps Flagship", cardNo: "35", hint: "" }, []) as { reason: string }).reason, "no_set"); // empty cache
});

test("resolveRow: set matching ignores case, spacing and punctuation", () => {
  const r = resolveRow({ set: "2026 TOPPS-flagship!", cardNo: "7", hint: "" }, cache);
  assert.equal(r.kind === "matched" && r.match.id, "5");
});

test("resolveRow: an empty or punctuation-only card number finds no card", () => {
  for (const cardNo of ["", "  ", "#"]) {
    assert.equal((resolveRow({ set: "2026 Topps Flagship", cardNo, hint: "" }, cache) as { reason: string }).reason, "no_card", JSON.stringify(cardNo));
  }
});

test("resolveRow: a punctuation-only hint (no words) falls back to the base card when there is one", () => {
  const r = resolveRow({ set: "2026 Topps Flagship", cardNo: "35", hint: "---" }, cache);
  assert.equal(r.kind === "matched" && r.match.id, "1"); // setKey('---') is '' and equals the base card's empty parallel key
});

test("resolveRow: a punctuation-only hint with no base card matches every candidate loosely (one = matched, several = review)", () => {
  const noBase = [c("a", "9", "Gold"), c("b", "9", "Blue"), c("z", "8", "Gold")];
  const many = resolveRow({ set: "2026 Topps Flagship", cardNo: "9", hint: "?!" }, noBase);
  assert.equal(many.kind === "review" && many.candidates.length, 2);
  const one = resolveRow({ set: "2026 Topps Flagship", cardNo: "8", hint: "?!" }, noBase);
  assert.equal(one.kind === "matched" && one.match.id, "z");
});

test("resolveRow: hints match case-insensitively, word by word, across parallel AND subset, with NULL parallel/subset treated as empty", () => {
  const rows = [c("p", "5", null, { subset: "Rookie Debut" }), c("q", "5", "Gold Refractor", { subset: null })];
  const bySubset = resolveRow({ set: "2026 Topps Flagship", cardNo: "5", hint: "ROOKIE" }, rows);
  assert.equal(bySubset.kind === "matched" && bySubset.match.id, "p");
  const byBoth = resolveRow({ set: "2026 Topps Flagship", cardNo: "5", hint: "refractor GOLD" }, rows);
  assert.equal(byBoth.kind === "matched" && byBoth.match.id, "q");
  const none = resolveRow({ set: "2026 Topps Flagship", cardNo: "5", hint: "rookie gold" }, rows); // words split across two candidates: neither has both
  assert.equal(none.kind === "unverified" && none.reason, "no_hint_match");
});

test("parsePaste: empty and whitespace-only input give no rows; a lone header gives no rows", () => {
  assert.deepEqual(parsePaste(""), []);
  assert.deepEqual(parsePaste("  \n\t\n"), []);
  assert.deepEqual(parsePaste("Set\tCard #\tParallel"), []);
});
