import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { moneyField, toCents } from "./format.ts";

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
