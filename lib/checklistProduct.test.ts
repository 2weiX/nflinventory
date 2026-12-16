import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CC_NFL_PRODUCTS, ccProductId, lineSlug } from "./checklistProduct.ts";
import { resolveForm, type ReviewForm } from "./scanReview.ts";
import type { CacheRow } from "./entry.ts";

test("ccProductId maps set_name + year, and refuses to guess", () => {
  assert.equal(ccProductId("Midnight", 2026), "nfl_midnight_2026");
  assert.equal(ccProductId("Topps Midnight", 2026), "nfl_midnight_2026");
  assert.equal(ccProductId("Flagship", 2026), "nfl_flagship_2026");
  assert.equal(ccProductId("Topps Chrome", 2025), "nfl_chrome_2025");
  assert.equal(ccProductId("Chrome Black", 2025), "nfl_chrome-black_2025");
  assert.equal(ccProductId("Donruss Optic", 2025), "nfl_optic_2025");
  assert.equal(ccProductId("Score", 1990), "nfl_score_1990");
  assert.equal(ccProductId("Midnight", 2031), null); // known line, no such year
  assert.equal(ccProductId("Mystery Set", 2026), null);
  assert.equal(ccProductId("Midnight", null), null);
  assert.equal(ccProductId(null, 2026), null);
  assert.equal(lineSlug("2026 Topps Chrome"), "chrome");
});

test("the Python sync carries the same product list", () => {
  const py = readFileSync(new URL("../tools/checklist_sync.py", import.meta.url), "utf8");
  const block = /PRODUCTS = \{([\s\S]*?)\n\}/.exec(py)?.[1] ?? "";
  const ids = [...block.matchAll(/"(nfl_[a-z0-9-]+_\d{4})"/g)].map((m) => m[1]).sort();
  assert.deepEqual(ids, [...CC_NFL_PRODUCTS].sort());
});

const form = (over: Partial<ReviewForm> = {}): ReviewForm => ({
  year: "2026", brand: "Topps", set_name: "Midnight", subset: "", player_names: "Some Player", card_number: "17",
  parallel: "", serial_to: "", serial_number: "", color: "", insert_name: "", team: "", jersey_number: "",
  is_rookie: false, is_auto: false, is_patch: false, ...over,
});
const row = (over: Partial<CacheRow>): CacheRow => ({
  id: "1", set_key: "2026toppsmidnight", set_label: "2026 Topps Midnight", card_no: "17", player_names: "Some Player",
  team: null, subset: null, parallel: null, serial_to: null, is_rookie: false, is_auto: false, is_patch: false,
  checklist_date: null, ...over,
});

test("scanReview: an empty cache leaves the scan unverified; the synced checklist row verifies it", () => {
  const before = resolveForm(form(), []);
  assert.equal(before.kind, "unverified");
  const after = resolveForm(form(), [row({}), row({ id: "2", card_no: "18", player_names: "Other" })]);
  assert.equal(after.kind, "matched");
  assert.equal(after.kind === "matched" && after.match.player_names, "Some Player");
});
