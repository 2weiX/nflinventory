import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePaste, resolveRow, summarize, cardFromResolution, type CacheRow } from "./entry.ts";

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
