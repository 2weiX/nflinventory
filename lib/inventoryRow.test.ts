import { test } from "node:test";
import assert from "node:assert/strict";
import { inventoryLayout, rowSelected, rowView } from "./inventoryRow.ts";
import { money } from "./format.ts";
import type { Card } from "./types.ts";

const card = (id: string, over: Partial<Card> = {}) =>
  ({
    id, year: 2026, brand: "Topps", set_name: "Chrome", card_number: "12", player_names: "Pat Mahomes", team: "KC",
    parallel: null, serial_to: null, serial_number: null, is_auto: false, is_patch: false, grader: null, grade: null,
    grading_candidate: null, status: "in_stock", lot_id: null, comp_cents: 1250, estimate_cents: null,
    ebay_epid: null, ebay_catalog_title: null, ...over,
  }) as unknown as Card;

test("rowView: one shape feeds both layouts", () => {
  const v = rowView([card("a"), card("b")]);
  assert.equal(v.id, "a");
  assert.deepEqual(v.ids, ["a", "b"]);
  assert.equal(v.href, "/cards/a");
  assert.equal(v.qty, 2);
  assert.equal(v.cardNumber, "12");
  assert.equal(v.setLine, "2026 Chrome");
  assert.equal(v.statusLabel, "In stock");
  assert.equal(v.price, money(1250));
  assert.equal(v.estimate, money(null));
  assert.equal(v.ebayCatalog, false);
});

test("rowView: PRICE shows the comp, else the list price (flagged), else a dash", () => {
  const comp = rowView([card("a", { comp_cents: 1250, list_price_cents: 900 })]);
  assert.equal(comp.price, money(1250));
  assert.equal(comp.priceIsList, false);
  const list = rowView([card("a", { comp_cents: null, list_price_cents: 900 })]);
  assert.equal(list.price, money(900));
  assert.equal(list.priceIsList, true);
  const none = rowView([card("a", { comp_cents: null, list_price_cents: null })]);
  assert.equal(none.price, money(null));
  assert.equal(none.priceIsList, false);
});

test("rowView: single card has no qty; lot, grading and catalog flags carry over", () => {
  const v = rowView([card("a", { lot_id: "L1", grading_candidate: "maybe", ebay_epid: "123", ebay_catalog_title: "T" })]);
  assert.equal(v.qty, null);
  assert.equal(v.inLot, true);
  assert.equal(v.gradeCandidate, "maybe");
  assert.equal(v.ebayCatalog, true);
  assert.equal(v.ebayTitle, "T");
  assert.equal(rowView([card("a", { grading_candidate: "no" })]).gradeCandidate, null);
});

test("rowSelected: a grouped row is ticked only when every copy is selected", () => {
  const v = rowView([card("a"), card("b")]);
  assert.equal(rowSelected(v, new Set(["a"])), false);
  assert.equal(rowSelected(v, new Set(["a", "b"])), true);
  assert.equal(rowSelected({ ids: [] }, new Set()), false);
});

test("inventoryLayout: cards on phones, table from the sm breakpoint", () => {
  assert.equal(inventoryLayout(375), "cards");
  assert.equal(inventoryLayout(639), "cards");
  assert.equal(inventoryLayout(640), "table");
  assert.equal(inventoryLayout(768), "table");
  assert.equal(inventoryLayout(1280), "table");
});

test("rowView: estimate badge from estimate_source, scp search url, price column badge", () => {
  const e = rowView([card("a", { estimate_cents: 2724, estimate_source: "cc-estimate" })]);
  assert.equal(e.estimateBadge, "e");
  assert.equal(e.priceBadge, "c");
  assert.equal(e.scpUrl, "https://www.sportscardspro.com/search?q=" + encodeURIComponent("2026 Topps Chrome Pat Mahomes 12"));
  assert.equal(rowView([card("a", { estimate_cents: 100, estimate_source: "comps-set" })]).estimateBadge, "l");
  // column not applied yet / no estimate: no badge, still a link
  assert.equal(rowView([card("a", { estimate_cents: 100 })]).estimateBadge, null);
  assert.equal(rowView([card("a", { estimate_cents: null, estimate_source: "cc-estimate" })]).estimateBadge, null);
  assert.match(rowView([card("a")]).scpUrl, /^https:\/\/www\.sportscardspro\.com\/search\?q=/);
  assert.equal(rowView([card("a", { comp_cents: null, list_price_cents: 900 })]).priceBadge, "l");
  assert.equal(rowView([card("a", { comp_cents: null, list_price_cents: null })]).priceBadge, null);
});
