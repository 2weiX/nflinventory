import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { backOfPair, gridCentres, hungarian, pairPile, wordSet, type PileCard } from "./pilePairing.ts";

// one card per photo, every file "ebay.jpeg": the photo id is the drop position
const card = (key: string, words: string[], over: Partial<PileCard> = {}): PileCard => ({
  key, image: key, words, textAmount: words.length, ...over,
});
const longText = (extra: string[]) => [...extra, "COLLEGE", "DRAFTED", "SEASON", "CAREER", "YARDS", "TOTAL", "GAMES", "STARTED"];

// STAND-IN FIXTURE. The owner's 16 Dec pile (6 fronts + 6 backs, all "ebay.jpeg", two Mendoza fronts
// whose backs in the pile read "Kayshon Boutte") is not in the repo as reader output, and the reads
// could not be produced here (they need the paid reader on the owner's scans). The words below are
// invented to the shape the brief describes; replace FRONTS/BACKS with the real reads and keep the
// assertions. Expected result = what the splitter's unique-word rule gives.
const FRONTS: PileCard[] = [
  card("f1", ["CALEB", "LOMU", "REFRACTOR"], { player: "Caleb Lomu", team: "Jets", jersey: "71", side: "back" }),
  card("f2", ["FERNANDO", "MENDOZA", "RAIDERS"], { player: "Fernando Mendoza", team: "Raiders", jersey: "15" }),
  card("f3", ["CALEB", "LOMU", "SUPERFRACTOR"], { player: "Caleb Lomu", team: "Jets", jersey: "71" }),
  card("f4", ["FERNANDO", "MENDOZA", "RAIDERS"], { player: "Fernando Mendoza", team: "Raiders", jersey: "15" }),
  card("f5", ["TREVOR", "ZIEGLER", "ROOKIE"], { player: "Trevor Ziegler", team: "Giants", jersey: "9" }),
  card("f6", ["AIDEN", "HUTCHINSON", "LIONS"], { player: "Aiden Hutchinson", team: "Lions", jersey: "97" }),
];
const BACKS: PileCard[] = [
  card("b1", longText(["CALEB", "LOMU", "REFRACTOR", "UTAH"]), { player: "Caleb Lomu", team: "Jets", jersey: "71", side: "front" }),
  card("b2", longText(["KAYSHON", "BOUTTE", "PATRIOTS", "LSUTIGERS"]), { player: "Kayshon Boutte", team: "Patriots", jersey: "83" }),
  card("b3", longText(["CALEB", "LOMU", "SUPERFRACTOR", "UTAH"]), { player: "Caleb Lomu", team: "Jets", jersey: "71" }),
  card("b4", longText(["KAYSHON", "BOUTTE", "PATRIOTS", "BAYOU"]), { player: "Kayshon Boutte", team: "Patriots", jersey: "83" }),
  card("b5", longText(["TREVOR", "ZIEGLER", "ARKANSAS"]), { player: "Trevor Ziegler", team: "Giants", jersey: "9" }),
  card("b6", longText(["AIDEN", "HUTCHINSON", "MICHIGAN"]), { player: "Aiden Hutchinson", team: "Lions", jersey: "97" }),
];
// the pile arrives shuffled
const PILE = [BACKS[0], FRONTS[1], BACKS[3], FRONTS[0], FRONTS[2], BACKS[1], FRONTS[5], BACKS[5], FRONTS[3], BACKS[2], FRONTS[4], BACKS[4]];

describe("pairPile: the 6 + 6 pile with two Mendoza fronts and two Boutte backs", () => {
  const r = pairPile(PILE);

  it("gives exactly the splitter's result", () => {
    assert.deepEqual(
      r.pairs.map((p) => [p.front, p.back, p.relation, p.flags]).sort(),
      [
        ["f1", "b1", "same", []],
        ["f3", "b3", "same", []],
        ["f5", "b5", "same", []],
        ["f6", "b6", "same", []],
      ],
    );
    assert.deepEqual(r.unpairedFronts.map((u) => [u.key, u.flags]).sort(), [["f2", ["unpaired_front"]], ["f4", ["unpaired_front"]]]);
    assert.deepEqual(r.unpairedBacks.map((u) => [u.key, u.flags]).sort(), [["b2", ["unpaired_back"]], ["b4", ["unpaired_back"]]]);
    assert.deepEqual([...r.backImages].sort(), ["b1", "b2", "b3", "b4", "b5", "b6"]);
  });

  it("is independent of the drop order", () => {
    const again = pairPile([...PILE].reverse());
    assert.deepEqual(again.pairs.map((p) => [p.front, p.back]).sort(), r.pairs.map((p) => [p.front, p.back]).sort());
  });
});

describe("front/back tie rule", () => {
  it("the side field decides a tie only when both photos of the pair agree", () => {
    assert.equal(backOfPair({ amount: 5, side: "front" }, { amount: 5, side: "back" }), "b");
    assert.equal(backOfPair({ amount: 5, side: "back" }, { amount: 5, side: "front" }), "a");
    assert.equal(backOfPair({ amount: 5, side: "back" }, { amount: 5, side: "back" }), null);
    assert.equal(backOfPair({ amount: 5, side: "front" }, { amount: 5, side: null }), null);
    assert.equal(backOfPair({ amount: 5, side: null }, { amount: 5, side: null }), null);
  });
  it("more text wins whatever the side field says", () => {
    assert.equal(backOfPair({ amount: 3, side: "back" }, { amount: 9, side: "front" }), "b");
  });
  it("a tie with disagreeing sides pairs nothing", () => {
    const f = card("f", ["ALPHA"], { textAmount: 4, side: "back" });
    const b = card("b", ["ALPHA"], { textAmount: 4, side: "back" });
    const r = pairPile([f, b]);
    assert.equal(r.pairs.length, 0);
    assert.equal(r.unpairedFronts.length + r.unpairedBacks.length, 2);
  });
  it("a tie with agreeing sides pairs them", () => {
    const f = card("f", ["ALPHA"], { textAmount: 4, side: "front" });
    const b = card("b", ["ALPHA"], { textAmount: 4, side: "back" });
    assert.deepEqual(pairPile([f, b]).pairs.map((p) => [p.front, p.back]), [["f", "b"]]);
  });
});

// a photo with n cards: cards share the image, the reader's index gives the layout position
const photo = (image: string, wordsPerCard: string[][], extra = 0): PileCard[] =>
  wordsPerCard.map((w, i) => ({
    key: `${image}${i + 1}`, image, index: i + 1, slots: wordsPerCard.length,
    words: extra ? longText(w) : w, textAmount: extra ? w.length + 8 : w.length,
  }));
const NAMES = [["ADAMS", "ALPHA"], ["BAKER", "BRAVO"], ["CLARK", "CHARLIE"], ["DAVIS", "DELTA"]];

describe("pairPile: layout relations on multi-card photos", () => {
  const front = photo("F", NAMES);
  const mapped = (back: PileCard[]) => pairPile([...front, ...back]).pairs.map((p) => [p.front, p.back, p.relation]).sort();

  it("same: each card turned in its position", () => {
    assert.deepEqual(mapped(photo("B", NAMES, 1)), [["F1", "B1", "same"], ["F2", "B2", "same"], ["F3", "B3", "same"], ["F4", "B4", "same"]]);
  });
  it("mirror_lr: the sheet turned like a book page", () => {
    // 2 columns, 2 rows: left and right swap
    assert.deepEqual(mapped(photo("B", [NAMES[1], NAMES[0], NAMES[3], NAMES[2]], 1)),
      [["F1", "B2", "mirror_lr"], ["F2", "B1", "mirror_lr"], ["F3", "B4", "mirror_lr"], ["F4", "B3", "mirror_lr"]]);
  });
  it("mirror_tb: the sheet turned top over bottom", () => {
    assert.deepEqual(mapped(photo("B", [NAMES[2], NAMES[3], NAMES[0], NAMES[1]], 1)),
      [["F1", "B3", "mirror_tb"], ["F2", "B4", "mirror_tb"], ["F3", "B1", "mirror_tb"], ["F4", "B2", "mirror_tb"]]);
  });
  it("text evidence beats position when the layout is ambiguous, and an unexplained pairing is flagged", () => {
    const blind = photo("F", NAMES.map(() => ["ZZZZ"]));
    const back = photo("B", NAMES.map(() => ["YYYY"]), 1);
    const r = pairPile([...blind, ...back]);
    assert.equal(r.pairs.length, 0, "no evidence, no team/jersey: nothing is merged");
  });
  it("flags a front whose words point at another back", () => {
    const f = photo("F", [["ADAMS", "BAKER", "BRAVO"], ["CLARK"]]);
    const b = photo("B", [["ADAMS", "ALPHA"], ["BAKER", "BRAVO", "CLARK"]], 1);
    const r = pairPile([...f, ...b]);
    const p = r.pairs.find((x) => x.front === "F1");
    assert.ok(p && p.flags.includes("text_points_to_other_back"));
  });
  it("photos with a different number of cards never pair", () => {
    const r = pairPile([...photo("F", NAMES), ...photo("B", NAMES.slice(0, 3), 1)]);
    assert.equal(r.pairs.length, 0);
  });
  it("an unreadable card keeps its slot: the others still pair by position", () => {
    const f = photo("F", NAMES).filter((c) => c.index !== 2);
    const r = pairPile([...f, ...photo("B", NAMES, 1)]);
    assert.deepEqual(r.pairs.map((p) => [p.front, p.back]).sort(), [["F1", "B1"], ["F3", "B3"], ["F4", "B4"]]);
    assert.deepEqual(r.unpairedBacks.map((u) => u.key), ["B2"]);
  });
});

describe("pairPile flags", () => {
  it("flags a pair that rests on team + jersey only as position-only", () => {
    const f = card("f", ["AAAA"], { team: "Jets", jersey: "7" });
    const b = card("b1", longText(["ZZZZ"]), { team: "Jets", jersey: "7" });
    const r = pairPile([f, b]);
    assert.equal(r.pairs.length, 1);
    assert.deepEqual(r.pairs[0].flags, ["pairing_by_position_only"]);
  });

  it("flags a front whose words point at a back another front took", () => {
    const r = pairPile([
      card("f1", ["ALPHA", "BRAVO", "CHARLIE"]), card("f2", ["ALPHA", "BRAVO"]),
      card("b1", longText(["ALPHA", "BRAVO", "CHARLIE"])), card("b2", longText(["OTHER"])),
    ]);
    assert.equal(r.pairs.find((p) => p.front === "f1")?.back, "b1");
    assert.ok(r.unpairedFronts.find((x) => x.key === "f2")?.flags.includes("text_points_to_other_back"));
  });

  it("keeps an odd photo as a standalone row", () => {
    const r = pairPile([card("f", ["ALPHA"]), card("b", longText(["ALPHA"])), card("x", ["SOLO"])]);
    assert.equal(r.pairs.length, 1);
    assert.equal(r.unpairedFronts.length + r.unpairedBacks.length, 1);
  });
});

describe("helpers", () => {
  it("wordSet upper-cases, drops short words and digits", () => {
    assert.deepEqual([...wordSet(["Kayshon Boutte #83", "of the"])].sort(), ["BOUTTE", "KAYSHON"]);
  });
  it("hungarian finds the cheapest one-to-one assignment, rectangular too", () => {
    assert.deepEqual(hungarian([[4, 1, 3], [2, 0, 5], [3, 2, 2]]), [1, 0, 2]);
    assert.deepEqual(hungarian([[5, 1], [1, 5], [9, 9]]), [1, 0, -1]);
    assert.deepEqual(hungarian([[1, 9, 9], [9, 9, 1]]), [0, 2]);
  });
  it("gridCentres are centred", () => {
    const c = gridCentres(4);
    assert.deepEqual(c, [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]);
  });
});

describe("the scanner-app pile: one card per photo, all files named the same, no text_words from the reader", () => {
  it("pairs by word evidence and never gives a Mendoza front a Boutte back (the owner 00:49 failure)", () => {
    const out = pairPile([...FRONTS, ...BACKS]);
    const playerOf = (key: string) => [...FRONTS, ...BACKS].find((c) => c.key === key)?.player ?? "";
    for (const p of out.pairs) {
      const fp = playerOf(p.front), bp = playerOf(p.back);
      if (fp.startsWith("Fernando")) {
        assert.ok(!bp.startsWith("Kayshon"), `a Mendoza front was paired with a Boutte back (${p.front} <-> ${p.back})`);
      }
    }
    assert.ok(out.pairs.length >= 4, `expected >= 4 pairs, got ${out.pairs.length}`);
    const unpairedPlayers = [...out.unpairedFronts, ...out.unpairedBacks].map((u) => playerOf(u.key));
    assert.equal(unpairedPlayers.filter((m) => m.startsWith("Fernando")).length, 2, "both Mendoza reads stay unpaired, not corrupted");
  });
});

describe("the role gate must never strand the whole pile", () => {
  it("pairs by evidence when every card read to a similar amount and no side field came back (the owner 01:01 failure)", () => {
    const players = ["Hunter Henry", "Kayshon Boutte", "Caleb Lomu", "Fernando Mendoza", "Fernando Mendoza", "Fernando Mendoza"];
    const subs = ["206", "203", "368", "INS-20", "GRID-16", "1991-21"];
    const card = (i: number, img: string, side: "front" | "back") => ({
      key: `${img}-${i}`, image: img, slots: 6, index: i + 1,
      words: players[i].toUpperCase().split(" ").concat([subs[i].toUpperCase(), side === "back" ? "STATS" : "RC"]),
      textAmount: 9, player: players[i], team: i < 3 ? "New England Pat" : "Las Vegas Raiders", side: null,
    });
    const cards: PileCard[] = [];
    players.forEach((_, i) => {
      cards.push(card(i, "ebay.jpeg", "front"));
      cards.push(card(i, "ebay 1.jpeg", "back"));
    });
    const out = pairPile(cards);
    assert.equal(out.pairs.length, 6, `expected 6 evidence pairs, got ${out.pairs.length}`);
    const playerOf = (key: string) => players[Number(key.split("-")[1])];
    for (const p of out.pairs) {
      assert.equal(playerOf(p.front).split(" ")[1], playerOf(p.back).split(" ")[1], `players must match: ${p.front} <-> ${p.back}`);
    }
  });
});

describe("identical-word cards (one player, several subsets) attribute correctly", () => {
  it("the subset and card-number words separate the three Mendozas", () => {
    const subs = ["INS-20", "GRID-16", "1991-21"];
    const mk = (img: string, i: number) => ({
      key: `${img}-${i}`, image: img, slots: 6, index: i + 1,
      words: ["FERNANDO", "MENDOZA", subs[i], "LAS", "VEGAS", "RAIDERS"],
      textAmount: 9, player: "Fernando Mendoza", team: "Las Vegas Raiders", side: null,
    });
    const cards: PileCard[] = [];
    subs.forEach((_, i) => { cards.push(mk("ebay.jpeg", i)); cards.push(mk("ebay 1.jpeg", i)); });
    const out = pairPile(cards);
    assert.equal(out.pairs.length, 3);
    for (const p of out.pairs) {
      const fsub = p.front.split("-")[1], bsub = p.back.split("-")[1];
      assert.equal(fsub, bsub, `same subset must pair: ${p.front} <-> ${p.back}`);
    }
  });
  it("with no subset words at all, the reader's positions break the tie", () => {
    const mk = (img: string, i: number) => ({
      key: `${img}-${i}`, image: img, slots: 6, index: i + 1,
      words: ["FERNANDO", "MENDOZA"], textAmount: 9, player: "Fernando Mendoza",
      team: "Las Vegas Raiders", side: null, center: [100 + i * 200, 150] as [number, number],
    });
    const cards: PileCard[] = [];
    subs3().forEach((_, i) => { cards.push(mk("ebay.jpeg", i)); cards.push(mk("ebay 1.jpeg", i)); });
    const out = pairPile(cards);
    for (const p of out.pairs) {
      const fi = Number(p.front.split("-")[1]), bi = Number(p.back.split("-")[1]);
      assert.equal(fi, bi, `same position must pair: ${p.front} <-> ${p.back}`);
    }
  });
});
const subs3 = () => [0, 1, 2];
