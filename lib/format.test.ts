import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ebayTitle, moneyField, toCents } from "./format.ts";

describe("toCents is a strict money parser", () => {
  it("parses plain dollars and cents", () => {
    assert.equal(toCents("12"), 1200);
    assert.equal(toCents("12.5"), 1250);
    assert.equal(toCents("12.50"), 1250);
    assert.equal(toCents(".5"), 50);
    assert.equal(toCents("0"), 0);
    assert.equal(toCents("$12.50"), 1250);
    assert.equal(toCents("  7.05 "), 705);
    assert.equal(toCents("19.99"), 1999); // no float drift
  });

  it("reads one trailing 2-digit comma group as cents: 12,50 is 12.50, never 1250 dollars", () => {
    assert.equal(toCents("12,50"), 1250);
    assert.equal(toCents("0,99"), 99);
  });

  it("rejects every other comma shape", () => {
    for (const bad of ["1,250", "1,250.00", "12,5", "12,500", "1,2,50", ",50", "12,", "12.50,"]) {
      assert.equal(toCents(bad), null, bad);
    }
  });

  it("rejects negatives", () => {
    for (const bad of ["-5", "-5.00", "-0.01", "$-5"]) assert.equal(toCents(bad), null, bad);
  });

  it("rejects more than 2 decimals, junk and blanks", () => {
    for (const bad of ["12.505", "12.", "1.2.3", "abc", "12abc", "", "   ", "$", "1e3"]) assert.equal(toCents(bad), null, bad);
  });
});

describe("moneyField separates blank from refused", () => {
  it("blank is no value, a rejected shape is bad", () => {
    assert.deepEqual(moneyField(""), { cents: null, bad: false });
    assert.deepEqual(moneyField("  "), { cents: null, bad: false });
    assert.deepEqual(moneyField("12.50"), { cents: 1250, bad: false });
    assert.deepEqual(moneyField("-3"), { cents: null, bad: true });
    assert.deepEqual(moneyField("1,250.00"), { cents: null, bad: true });
  });
});

describe("ebayTitle is capped at the eBay limit of 80 characters", () => {
  const base = {
    year: 2026, brand: "Topps", set_name: "Chrome", subset: null, player_names: "Caleb Williams", card_number: "101",
    parallel: "Gold Refractor", serial_to: 50, is_rookie: true, is_auto: false, is_patch: false, team: "Bears",
  };

  it("leaves a title of 80 characters or fewer untouched", () => {
    assert.equal(ebayTitle(base), "2026 Topps Chrome Caleb Williams #101 Gold Refractor /50 RC Bears");
  });

  it("drops trailing optional parts rather than cutting a word, when the full title is too long", () => {
    const t = ebayTitle({ ...base, subset: "Rookie Debut Showcase Edition", is_auto: true, is_patch: true });
    assert.ok(t.length <= 80);
    assert.ok(t.startsWith("2026 Topps Chrome Rookie Debut Showcase Edition Caleb Williams #101"));
    assert.ok(!t.endsWith("Bears"));
  });

  it("hard-truncates to exactly 80 when a single part alone is longer, never rejects", () => {
    const t = ebayTitle({ ...base, year: null, brand: null, set_name: null, player_names: "X".repeat(200), parallel: null, serial_to: null, is_rookie: false, team: null });
    assert.equal(t.length, 80);
    assert.equal(t, "X".repeat(80));
  });

  it("never drops the player to fit: an over-long year/brand/set/player core is cut at 80 characters", () => {
    const player = "Fernando Mendoza-Hernandez de la Santisima Trinidad Gonzalez Villanueva Montgomery";
    const t = ebayTitle({ ...base, player_names: player, parallel: null, serial_to: null, is_rookie: false, team: null });
    assert.equal(t, `2026 Topps Chrome ${player}`.slice(0, 80));
    assert.equal(t.length, 80);
  });

  it("keeps an 80-character title whole and drops the last part of an 81-character one", () => {
    const at = (n: number) => ebayTitle({ ...base, year: null, brand: null, set_name: null, player_names: "Y".repeat(n - 3), card_number: "1", parallel: null, serial_to: null, is_rookie: false, team: null });
    assert.equal(at(80).length, 80);
    assert.equal(at(81), "Y".repeat(78)); // the "#1" part goes, so the title is under the limit
  });
});
