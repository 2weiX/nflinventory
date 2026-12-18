import { test } from "node:test";
import assert from "node:assert/strict";
import { priceColumnBadge, scpSearchUrl, sourceBadge } from "./priceBadge.ts";

test("sourceBadge maps the recorded sources", () => {
  assert.equal(sourceBadge("pc-exact"), "c");
  for (const s of ["comps-exact", "comps-set", "comps-player"]) assert.equal(sourceBadge(s), "l");
  for (const s of ["cc-estimate", "cc-estimate-relaxed"]) assert.equal(sourceBadge(s), "e");
  for (const s of ["manual", "comps", "", null, undefined]) assert.equal(sourceBadge(s), null);
});

test("priceColumnBadge: comp -> c, list fallback -> l, nothing -> null", () => {
  assert.equal(priceColumnBadge({ comp_cents: 500, list_price_cents: 900 }), "c");
  assert.equal(priceColumnBadge({ comp_cents: null, list_price_cents: 900 }), "l");
  assert.equal(priceColumnBadge({ comp_cents: null, list_price_cents: null }), null);
});

test("scpSearchUrl: search-products, identity words joined with + (#119)", () => {
  assert.equal(
    scpSearchUrl({ year: 2026, brand: "Topps", set_name: "Chrome", subset: null, player_names: "Jordan Love", card_number: "12", serial_to: 99, parallel: "Refractor", color: "Gold" }),
    "https://www.sportscardspro.com/search-products?q=Jordan+Love+12+2026+Topps+Chrome+%2F99+Refractor+Gold",
  );
});

test("scpSearchUrl skips blanks and encodes", () => {
  assert.equal(
    scpSearchUrl({ set_name: "Chrome", subset: " ", player_names: "J. Love & Co", card_number: "12", parallel: "" }),
    "https://www.sportscardspro.com/search-products?q=J.+Love+%26+Co+12+Chrome",
  );
});
