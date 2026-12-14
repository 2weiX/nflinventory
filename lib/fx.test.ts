import { test } from "node:test";
import assert from "node:assert/strict";
import { eurToUsdCents, eurUsdRate, parseBundesbankCsv, parseFrankfurterJson } from "./fx.ts";

test("eurUsdRate: the first working source wins", async () => {
  const f = async (url: string) => {
    if (url.includes("bundesbank")) return new Response("not a csv", { status: 200 });
    return new Response('{"base":"EUR","date":"2026-12-14","rates":{"USD":1.0754}}', { status: 200 });
  };
  const r = await eurUsdRate(f);
  assert.deepEqual(r, { rate: 1.0754, date: "2026-12-14", source: "frankfurter-ecb" });
});

test("eurUsdRate: every source failing throws", async () => {
  const f = async () => new Response("{}", { status: 503 });
  await assert.rejects(eurUsdRate(f));
});

test("parsers", () => {
  assert.deepEqual(parseFrankfurterJson('{"base":"EUR","date":"2026-12-14","rates":{"USD":1.0754}}'), { rate: 1.0754, date: "2026-12-14", source: "frankfurter-ecb" });
  assert.equal(parseFrankfurterJson('{"rates":{}}'), null);
  const csv = "date;value\n2026-12-11;1.0812\n2026-12-12;1.0840\n";
  assert.deepEqual(parseBundesbankCsv(csv), { rate: 1.084, date: "2026-12-12", source: "bundesbank" });
});

test("eurToUsdCents: exact half-up, no float drift", () => {
  assert.equal(eurToUsdCents(10000, 1.084), 10840);
  assert.equal(eurToUsdCents(4500, 1.084), 4878);   // 4878.0 exactly
  assert.equal(eurToUsdCents(1, 1.085), 1);         // 1.085 -> 1, half-up
  assert.equal(eurToUsdCents(100, 1.085), 109);     // 108.5 -> 109, half-up
});
