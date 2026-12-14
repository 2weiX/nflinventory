import { test } from "node:test";
import assert from "node:assert/strict";
import { usdToEurCents, convertCompsToEur, eurToUsdCents } from "./fx.ts";
import { compsQuery, compsQueryTiers } from "./values.ts";

const card = { year: 2026, brand: "Topps", set_name: "Chrome", subset: " rookies", player_names: "Caleb Williams", card_number: "101", parallel: "Gold Refractor", serial_to: 50 };

test("compsQueryTiers: exact, then set, then player, no duplicates", () => {
  const tiers = compsQueryTiers(card);
  assert.deepEqual(tiers.map((t) => t.tier), ["exact", "set", "player"]);
  assert.match(tiers[0].query, /#101/);
  assert.match(tiers[0].query, /Gold Refractor/);
  assert.match(tiers[1].query, /Chrome/);
  assert.ok(!/#101/.test(tiers[1].query), "the set tier drops the card number");
  assert.match(tiers[2].query, /Caleb Williams 2026/);
  // a card with a number but no set still yields distinct tiers
  const t2 = compsQueryTiers({ ...card, set_name: null });
  assert.ok(t2.length >= 2);
});

test("compsQuery stays the exact tier", () => {
  assert.equal(compsQueryTiers(card)[0].query, compsQuery(card));
});

test("usdToEurCents: exact half-up on the quotient", () => {
  assert.equal(usdToEurCents(10840, 1.084), 10000);   // round trip of eurToUsdCents(10000)
  assert.equal(usdToEurCents(10000, 1.084), 9225);    // 9225.09 -> 9225
  assert.equal(usdToEurCents(109, 2.0), 55);          // 54.5 -> 55, half up
  assert.equal(usdToEurCents(3, 2.0), 2);             // 1.5 -> 2, half up
  assert.equal(eurToUsdCents(usdToEurCents(10000, 1.0754), 1.0754), 10000); // round trip
});

test("convertCompsToEur converts every price and keeps the rest", () => {
  const out = convertCompsToEur([
    { title: "A", price_cents: 10840, url: "https://ebay.com/a" },
    { title: "B", price_cents: 2000, url: null },
  ], 1.084);
  assert.equal(out[0].price_cents, 10000);
  assert.equal(out[1].price_cents, 1845); // 18.45... -> 1845 cents (rounds to nearest)
  assert.equal(out[0].title, "A");
  assert.equal(out[1].url, null);
});
