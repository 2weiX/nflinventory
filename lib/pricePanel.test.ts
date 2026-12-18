import { test } from "node:test";
import assert from "node:assert/strict";
import { ccPanel, median, parsePcReply, pickPcVariant, pcExactCents, planAsksWrite, planCcEstimateWrite, planPcExactWrite } from "./pricePanel.ts";
import { compsQueryTiers } from "./values.ts";
import { findParallel, parallelsMatch, PARALLELS } from "./parallels.ts";

const ROWS = parsePcReply({
  rows: [
    { card_no: "035", parallel: "Gold Wave Refractor", run: "/50", raw: 100, psa10: "240.00*", est_strict: 100, est_relaxed: "230*" },
    { card_no: "35", parallel: "Gold Geometric Refractor", run: 50, raw_cents: 9000, psa10: 300 },
    { card_no: "35", parallel: null, raw: 4 },
    { card_no: "", raw: 1 },
    "junk",
  ],
});

test("pc reply parsing: rows, stars (guesstimates), cents keys, dollars, junk dropped", () => {
  assert.equal(ROWS.length, 3);
  assert.deepEqual(ROWS[0], { card_no: "035", parallel: "Gold Wave Refractor", run: 50, raw: { usd_cents: 10000, guess: false }, psa10: { usd_cents: 24000, guess: true }, g9: null, strict: { usd_cents: 10000, guess: false }, relaxed: { usd_cents: 23000, guess: true } });
  assert.equal(ROWS[1].raw?.usd_cents, 9000);
  assert.deepEqual(parsePcReply(null), []);
  assert.deepEqual(parsePcReply({ rows: "x" }), []);
  assert.equal(parsePcReply([{ card_no: 7, parallel: "" }])[0].card_no, "7");
});

test("variant pick: card number ignores leading zeros; Gold Wave and Gold Geometric are never folded", () => {
  const wave = pickPcVariant(ROWS, { card_number: "35", parallel: "Gold Wave", serial_to: 50 });
  assert.equal(wave?.parallel, "Gold Wave Refractor");
  const geo = pickPcVariant(ROWS, { card_number: "35", parallel: "Gold Geometric", serial_to: null });
  assert.equal(geo?.parallel, "Gold Geometric Refractor");
  assert.equal(pickPcVariant(ROWS, { card_number: "35", parallel: null, serial_to: null })?.raw?.usd_cents, 400);
  assert.equal(pickPcVariant(ROWS, { card_number: "35", parallel: "Gold", serial_to: null }), null); // ambiguous name: never guessed
  assert.equal(pickPcVariant(ROWS, { card_number: "99", parallel: null, serial_to: null }), null);
});

test("parallel table: same color is not the same parallel, base only matches base, the table is well-formed", () => {
  assert.equal(parallelsMatch("Gold Wave Refractor", "gold wave"), true);
  assert.equal(parallelsMatch("Gold Wave Refractor", "Gold Geometric Refractor"), false);
  assert.equal(parallelsMatch(null, "Base"), true);
  assert.equal(parallelsMatch(null, "Gold Wave"), false);
  assert.equal(findParallel("Gold Wave")?.color, "gold");
  assert.equal(findParallel("Gold Wave")?.print_run, 50);
  for (const e of PARALLELS) assert.ok(e.id && e.canonical && e.color && e.print_run > 0 && e.names.cc?.length, e.id);
});

test("EUR conversion: cc USD prices become EUR cents at the daily rate; both estimates shown, no 2x gate", () => {
  const p = ccPanel(ROWS[0], 1.25);
  assert.deepEqual(p.estimates, [
    { key: "strict", method: "tier-median", cents: 8000 },
    { key: "relaxed", method: "ladder-derivation", cents: 18400 }, // 2.3x apart: still both shown
  ]);
  assert.deepEqual(p.psa10, { cents: 19200, estimated: true });
});

test("no pc variant: no estimates and no PSA 10 (never interpolated)", () => {
  const p = ccPanel(null, 1.25);
  assert.deepEqual(p.estimates, []);
  assert.equal(p.psa10, null);
  assert.equal(ccPanel(ROWS[2], 1.25).psa10, null);
});

test("tier ladder: exact, then set, then player + year; duplicates collapse", () => {
  const c = { year: 2026, brand: "Topps", set_name: "Chrome", subset: null, player_names: "Caleb Williams", card_number: "101", parallel: "Gold", serial_to: 50 };
  assert.deepEqual(compsQueryTiers(c).map((t) => [t.tier, t.query]), [
    ["exact", "2026 Topps Chrome Caleb Williams #101 Gold /50"],
    ["set", "2026 Topps Chrome Caleb Williams"],
    ["player", "Caleb Williams 2026"],
  ]);
});

test("write rules: asks of any tier write estimate_cents only, never comp_cents (asks are not sold prices)", () => {
  const exact = planAsksWrite("exact", 17500, 3);
  assert.deepEqual(exact, { estimate_cents: 17500, source: "comps-exact", note: "estimate set to 175.00 EUR from 3 asking prices of the exact card - asks, not a sold comp" });
  assert.equal("comp_cents" in exact, false);
  const set = planAsksWrite("set", 16000, 3);
  assert.equal("comp_cents" in set, false);
  assert.equal(set.estimate_cents, 16000);
  assert.equal(set.source, "comps-set");
  assert.match(set.note, /^estimate set to 160\.00 EUR from the set tier.* - not a comp for the exact card$/);
  assert.equal(planAsksWrite("player", 100, 2).source, "comps-player");
});

test("write rules: a cc estimate writes estimate_cents only, with its method in the source", () => {
  const strict = planCcEstimateWrite({ key: "strict", method: "tier-median", cents: 15500 }, true);
  assert.deepEqual(strict, { estimate_cents: 15500, source: "cc-estimate", note: "estimate set to 155.00 EUR from the cc tier-median estimate - eBay returned nothing" });
  const relaxed = planCcEstimateWrite({ key: "relaxed", method: "ladder-derivation", cents: 100 }, false);
  assert.equal(relaxed.source, "cc-estimate-relaxed");
  assert.equal("comp_cents" in relaxed, false);
});

test("median", () => {
  assert.equal(median([300, 100, 200]), 200);
  assert.equal(median([100, 201]), 151);
});

const SCP = "https://www.sportscardspro.com/console/football-cards-2026-topps-midnight";
const PCTEXT = "Pricing\n| card | raw |\n#PCJSON#" + JSON.stringify([
  { card_no: "7", players: "A", set_name: "S", product_name: "P", product_id: 1, parallel: "Gold", run: 50, kind: "real", raw_usd: 40.5, as_of: "2026-12-18", g9_usd: 60, psa10_usd: 120, est_avg: 55, est_median: 45, scp_url: SCP },
  { card_no: "8", parallel: null, run: null, kind: "guess", raw_usd: 3, est_avg: 4, est_median: null, scp_url: null },
  { card_no: "9", parallel: "Red", kind: "stored", raw_usd: null, est_avg: null, est_median: 9 },
  { card_no: "10", kind: "none" },
]) + "\n";

test("parsePcReply: a #PCJSON# text reply -> rows with kinds, raw cents, scp_url and the est mapping", () => {
  const rows = parsePcReply(PCTEXT);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], {
    card_no: "7", parallel: "Gold", run: 50, raw: { usd_cents: 4050, guess: false }, psa10: { usd_cents: 12000, guess: false },
    g9: { usd_cents: 6000, guess: false }, strict: { usd_cents: 4500, guess: false }, relaxed: { usd_cents: 5500, guess: false },
    as_of: "2026-12-18", scp_url: SCP, real: true,
  });
  assert.equal(rows[1].real, false);
  assert.deepEqual(rows[1].strict, { usd_cents: 400, guess: false }); // median missing -> avg
  assert.deepEqual(rows[2].relaxed, { usd_cents: 900, guess: false }); // avg missing -> median
  assert.equal(rows[2].raw, null);
  assert.deepEqual(parsePcReply("no marker here"), []);
  assert.deepEqual(parsePcReply("#PCJSON#{not json"), []);
});

test("planPcExactWrite fires only for a real row with a raw price", () => {
  const [real, guess, stored] = parsePcReply(PCTEXT);
  assert.equal(planPcExactWrite(real, 4000)?.comp_cents, 4000);
  assert.equal(planPcExactWrite(guess, 400), null);
  assert.equal(planPcExactWrite({ ...real, raw: null }, 400), null);
  assert.equal(planPcExactWrite(stored, 900), null);
  assert.equal(pcExactCents(guess, 1.25), null);
});

test("planPcExactWrite: the sold-based exact price is the comp and the estimate follows it", () => {
  const row = parsePcReply([{ card_no: "7", parallel: "Gold", raw: 50, kind: "real" }])[0];
  assert.deepEqual(planPcExactWrite(row, 4000), {
    comp_cents: 4000, estimate_cents: 4000, source: "pc-exact",
    note: "comp set to 40.00 EUR from the price store's exact variant (sold-based); the estimate follows it",
  });
});

test("pcExactCents: a real raw price counts; a guesstimate or missing raw never does", () => {
  const [real, guess, none] = parsePcReply([{ card_no: "1", raw: 50, kind: "real" }, { card_no: "2", raw: "50.00*", kind: "real" }, { card_no: "3", psa10: 90, kind: "real" }]);
  assert.equal(pcExactCents(real, 1.25), 4000);
  assert.equal(pcExactCents(guess, 1.25), null);
  assert.equal(pcExactCents(none, 1.25), null);
  assert.equal(pcExactCents(null, 1.25), null);
});
