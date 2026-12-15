import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordValueHistory, valueHistoryRows } from "./valueHistory.ts";

test("a new card logs every value it starts with, once per distinct amount", () => {
  assert.deepEqual(valueHistoryRows("c1", null, { estimate_cents: 500, comp_cents: 700 }, "manual"), [
    { card_id: "c1", value_cents: 500, source: "manual" }, { card_id: "c1", value_cents: 700, source: "manual" },
  ]);
  assert.equal(valueHistoryRows("c1", null, { estimate_cents: 500, comp_cents: 500 }, "import").length, 1, "same amount twice is one row");
  assert.deepEqual(valueHistoryRows("c1", null, { estimate_cents: null, comp_cents: undefined }, "manual"), [], "nothing set, nothing logged");
});

test("an edit logs only what changed", () => {
  const before = { estimate_cents: 500, comp_cents: 700 };
  assert.deepEqual(valueHistoryRows("c1", before, { estimate_cents: 500, comp_cents: 700 }, "manual"), []);
  assert.deepEqual(valueHistoryRows("c1", before, { estimate_cents: 650, comp_cents: 700 }, "manual"), [{ card_id: "c1", value_cents: 650, source: "manual" }]);
  assert.deepEqual(valueHistoryRows("c1", { estimate_cents: null, comp_cents: null }, { estimate_cents: 0, comp_cents: null }, "manual"), [{ card_id: "c1", value_cents: 0, source: "manual" }], "0 is a value");
  assert.deepEqual(valueHistoryRows("c1", before, { estimate_cents: null, comp_cents: 700 }, "manual"), [], "clearing a value logs nothing");
});

test("bad amounts are never logged (the column has a check >= 0)", () => {
  assert.deepEqual(valueHistoryRows("c1", null, { estimate_cents: -1, comp_cents: 1.5 }, "manual"), []);
});

test("recording is best effort: a failing insert never throws", async () => {
  const boom = { from: () => ({ insert: () => { throw new Error("rls"); } }) } as unknown as SupabaseClient;
  await recordValueHistory(boom, [{ card_id: "c", value_cents: 1, source: "s" }]);
  let called = false;
  const spy = { from: () => ({ insert: () => { called = true; } }) } as unknown as SupabaseClient;
  await recordValueHistory(spy, []);
  assert.equal(called, false, "no rows, no call");
});
