import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeBackAuthority } from "./pairMerge.ts";
import type { ReviewForm } from "./scanReview.ts";

const blank: ReviewForm = { year: "", brand: "", set_name: "", subset: "", player_names: "", card_number: "", parallel: "", serial_to: "", serial_number: "", color: "", insert_name: "", team: "", jersey_number: "", is_rookie: false, is_auto: false, is_patch: false };

test("conflicting reads: the FRONT keeps the player (owner ruling 16 Dec), the back keeps year/number, mismatches surface", () => {
  const front = { ...blank, player_names: "Pat Mahomes", year: "2024", brand: "Topps", set_name: "Chrome", card_number: "12" };
  const back = { ...blank, player_names: "Patrick Mahomes", year: "2025", brand: "Topps", set_name: "Chrome", card_number: "21" };
  const { form, mismatches } = mergeBackAuthority(front, back);
  assert.equal(form.player_names, "Pat Mahomes"); // the back text names other players (stats lines) - the front shows the actual card
  assert.equal(form.year, "2025");
  assert.equal(form.card_number, "21");
  assert.equal(mismatches.length, 3);
  assert.ok(mismatches.every((m) => m.startsWith("read_mismatch")));
  assert.match(mismatches.join(" "), /player_names front "Pat Mahomes" vs back "Patrick Mahomes" \(front kept\)/);
});

test("agreeing reads raise no mismatch; the front keeps its own player spelling and fills what the back left empty", () => {
  const front = { ...blank, player_names: "A B", team: "Chiefs", is_rookie: true };
  const back = { ...blank, player_names: "a  b", card_number: "7" };
  const { form, mismatches } = mergeBackAuthority(front, back);
  assert.deepEqual(mismatches, []);
  assert.equal(form.player_names, "A B"); // normalized-equal names keep the front's spelling
  assert.equal(form.team, "Chiefs");
  assert.equal(form.card_number, "7");
  assert.equal(form.is_rookie, true);
});
