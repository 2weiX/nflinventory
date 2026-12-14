import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mappingsFor, nameKey, overlapCount, pickPartner, type NameGroup } from "./sheetPairing.ts";

describe("nameKey", () => {
  it("strips punctuation and takes the first name of a combo", () => {
    assert.equal(nameKey("Emeka Egbuka / Carnell Tate"), "emeka egbuka");
    assert.equal(nameKey("Elic Ayomanor (RC)"), "elic ayomanor rc");
  });
});

describe("mappingsFor", () => {
  it("offers identity, reverse and the two transpositions", () => {
    const ms = mappingsFor(4);
    assert.equal(ms.length, 4);
    assert.deepEqual(ms[0], [0, 1, 2, 3]);
    assert.deepEqual(ms[1], [3, 2, 1, 0]);
    for (const m of ms) assert.deepEqual([...m].sort((a, b) => a - b), [0, 1, 2, 3]);
  });
});

describe("overlapCount", () => {
  it("counts containment and shared long words", () => {
    assert.equal(overlapCount(["elic ayomanor"], ["elic ayomanor"], [0]), 1);
    assert.equal(overlapCount(["emeka egbuka"], ["emeka egbuka tate"], [0]), 1);
    assert.equal(overlapCount(["jeremiyah love"], ["love jeremiyah"], [0]), 1);
    assert.equal(overlapCount(["a b"], ["c d"], [0]), 0);
  });
});

describe("pickPartner", () => {
  const groups = (names: string[][]): NameGroup[] => names.map((names, i) => ({ id: i + 1, names }));

  it("pairs fronts with the backs group whose names overlap, majority rule", () => {
    const g = groups([["emeka egbuka", "elic ayomanor"], ["", ""], ["ayomanor elic", "egbuka emeka"]]);
    const pick = pickPartner(g, 0, new Set());
    assert.ok(pick);
    assert.equal(pick.backIdx, 2);
    assert.equal(pick.overlap, 2);
  });

  it("finds the reversed mapping when the backs photo was shot the other way round", () => {
    const g = groups([["emeka egbuka", "elic ayomanor"], ["ayomanor elic", "egbuka emeka"]]);
    const pick = pickPartner(g, 0, new Set());
    assert.ok(pick);
    assert.equal(pick.backIdx, 1);
    assert.deepEqual(pick.mapping, [1, 0]);
  });

  it("returns null when no back group overlaps enough (the side field is noise, names decide)", () => {
    const g = groups([["emeka egbuka", "elic ayomanor"], ["caleb williams", "jalen milroe"]]);
    assert.equal(pickPartner(g, 0, new Set()), null);
  });

  it("never pairs a group with itself or an already-taken group", () => {
    const g = groups([["emeka egbuka"], ["emeka egbuka"]]);
    const taken = new Set([1]);
    assert.equal(pickPartner(g, 0, taken), null);
  });
});
