import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mappingsFor, nameKey, namesByIndex, overlapCount, pairFrontsWithBacks, pickPartner, rowByIndex, type NameGroup } from "./sheetPairing.ts";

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

describe("merging by the reader's card index, not the filtered position", () => {
  type Row = { index: number; ready: boolean; name: string; back?: string };
  const six = (errored: number[], tag: string): Row[] =>
    [1, 2, 3, 4, 5, 6].map((index) => ({ index, ready: !errored.includes(index), name: `player${"abcdef"[index - 1]} ${"uvwxyz"[index - 1]}${"uvwxyz"[index - 1]}${"uvwxyz"[index - 1]}`, back: tag + index }));

  it("namesByIndex keeps a blank slot for the errored card so later cards do not shift", () => {
    const names = namesByIndex(six([2], "f"), (r) => r.name);
    assert.equal(names.length, 6);
    assert.equal(names[1], "");
    assert.equal(names[2], "playerc www");
  });

  it("a 6-card front group with card 2 errored merges 1,3,4,5,6 with the right backs and leaves 2 alone", () => {
    const fronts = six([2], "front");
    const backs = six([], "back");
    const groups: NameGroup[] = [
      { id: 1, names: namesByIndex(fronts, (r) => r.name), readyCount: fronts.filter((r) => r.ready).length },
      { id: 2, names: namesByIndex(backs, (r) => r.name), readyCount: 6 },
    ];
    const pick = pickPartner(groups, 0, new Set());
    assert.ok(pick);
    assert.equal(pick.backIdx, 1);
    assert.equal(pick.overlap, 5);
    const merged = pairFrontsWithBacks(fronts, backs, pick.mapping);
    assert.deepEqual(merged.map((m) => [m.front.index, m.back?.index]),
      [[1, 1], [2, undefined], [3, 3], [4, 4], [5, 5], [6, 6]]);
    // the old positional lookup gave front 3 the back of card 4 (the gap shifted everything)
    assert.equal(merged[2].back?.back, "back3");
  });

  it("an errored BACK card is skipped, not replaced by its neighbour", () => {
    const merged = pairFrontsWithBacks(six([], "f"), six([3], "b"), [0, 1, 2, 3, 4, 5]);
    assert.equal(merged[2].back, undefined);
    assert.equal(merged[3].back?.index, 4);
  });

  it("works under a reversed mapping in index space", () => {
    const rev = mappingsFor(6)[1];
    const merged = pairFrontsWithBacks(six([2], "f"), six([], "b"), rev);
    assert.deepEqual(merged.map((m) => m.back?.index), [6, undefined, 4, 3, 2, 1]);
  });

  it("rowByIndex looks up by the reader's index when rows are missing", () => {
    const rows = six([], "f").filter((r) => r.index !== 2);
    assert.equal(rowByIndex(rows, 3)?.index, 3);
    assert.equal(rowByIndex(rows, 2), undefined);
  });
});
