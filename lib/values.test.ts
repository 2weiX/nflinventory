import { test } from "node:test";
import assert from "node:assert/strict";
import { checkManualValue, compsQuery, isFresh, normalizeComps, sortHistory, sourceLabel } from "./values.ts";

test("sourceLabel names known sources and keeps the query", () => {
  assert.equal(sourceLabel("manual"), "Manual");
  assert.equal(sourceLabel("football:pc mendoza /299"), "Football MCP · ask comps (mendoza /299)");
  assert.equal(sourceLabel("my notebook"), "my notebook");
});

test("checkManualValue", () => {
  assert.equal(checkManualValue(null, "").ok, false);
  assert.equal(checkManualValue(0, "").ok, false);
  assert.deepEqual(checkManualValue(500, "  "), { ok: true, source: "manual" });
  assert.deepEqual(checkManualValue(500, " show price "), { ok: true, source: "show price" });
});

test("sortHistory newest first, does not mutate", () => {
  const rows = [
    { id: "a", card_id: "c", value_cents: 1, source: "manual", observed_at: "2026-11-01T00:00:00Z" },
    { id: "b", card_id: "c", value_cents: 2, source: "manual", observed_at: "2026-11-20T00:00:00Z" },
  ];
  assert.deepEqual(sortHistory(rows).map((r) => r.id), ["b", "a"]);
  assert.equal(rows[0].id, "a");
});

test("isFresh", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  assert.equal(isFresh("2026-11-28T00:00:00Z", now), true);
  assert.equal(isFresh("2026-11-26T00:00:00Z", now), false);
  assert.equal(isFresh("garbage", now), false);
});

test("normalizeComps keeps 3 valid asks, accepts dollars, rejects bad urls", () => {
  const c = normalizeComps([
    { title: "a", price_cents: 500, url: "https://ebay.com/1" },
    { title: "b", price: 12.34, url: "javascript:x" },
    { title: "c", price_cents: 0 },
    { title: "d", price_cents: 900 },
    { title: "e", price_cents: 100 },
    { title: "f", price_cents: 200 },
  ]);
  assert.equal(c.length, 3);
  assert.equal(c[1].price_cents, 1234);
  assert.equal(c[1].url, null);
  assert.deepEqual(normalizeComps("nope"), []);
});

test("compsQuery", () => {
  assert.equal(
    compsQuery({ year: 2026, brand: "Topps", set_name: "Flagship", subset: null, player_names: "Jalen Hurts", card_number: "35", parallel: "Gold", serial_to: 50 }),
    "2026 Topps Flagship Jalen Hurts #35 Gold /50",
  );
});

test("valueChanges: only new non-empty estimate/comp values make history rows", async () => {
  const { valueChanges } = await import("./values.ts");
  const none = { estimate_cents: null, comp_cents: null };
  assert.deepEqual(valueChanges(none, { estimate_cents: 500, comp_cents: 700 }), [{ value_cents: 500, source: "manual:edit" }, { value_cents: 700, source: "manual:edit" }]);
  assert.deepEqual(valueChanges({ estimate_cents: 500, comp_cents: 700 }, { estimate_cents: 500, comp_cents: 800 }), [{ value_cents: 800, source: "manual:edit" }]);
  assert.deepEqual(valueChanges({ estimate_cents: 500, comp_cents: null }, none), [], "clearing a value is not a new value");
});
