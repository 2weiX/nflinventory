import { test } from "node:test";
import assert from "node:assert/strict";
import { ebayTitle } from "./format.ts";

const base = { year: 2026, brand: "Topps", set_name: "Chrome", subset: null, player_names: "Caleb Williams", card_number: "101", parallel: null, serial_to: null, is_rookie: false, is_auto: false, is_patch: false, team: null };

test("a short title keeps every part, in order", () => {
  assert.equal(ebayTitle({ ...base, parallel: "Gold Refractor", serial_to: 50, is_rookie: true, team: "Bears" }), "2026 Topps Chrome Caleb Williams #101 Gold Refractor /50 RC Bears");
});

test("a long title drops trailing parts, never cuts one in half, and stays within 80", () => {
  const t = ebayTitle({ ...base, subset: "Rookie Premiere Draft Class Edition", parallel: "Superfractor Orange Wave", serial_to: 25, is_rookie: true, is_auto: true, is_patch: true, team: "Chicago Bears" });
  assert.ok(t.length <= 80);
  assert.ok(t.startsWith("2026 Topps Chrome Rookie Premiere Draft Class Edition Caleb Williams #101"));
  assert.ok(!t.endsWith("Chicago Bears"));
  assert.ok(!/\s$/.test(t));
});

test("one oversized part is hard-cut at 80", () => {
  const t = ebayTitle({ ...base, player_names: "X".repeat(120), year: null, brand: null, set_name: null });
  assert.equal(t.length, 80);
});
