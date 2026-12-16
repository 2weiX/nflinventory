// S16: payload validation, edge / buy-flag maths, whole-board ratio, the .20 discount, the stale-data warning, link parsing.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ageLabel, edge, effectiveAsk, FALLBACK_MARGIN_CENTS, hasDiscount, isBuyFlag, isUnpriced, isUpcomingOrLive, maxBid, moneyIn, parseBreakId, settleBuys,
  sortByEdge, staleness, validateIngest, wholeBoardRatio, STALE_MS, STALE_VOLATILE_MS,
} from "./boards.ts";

const spot = (o: Record<string, unknown> = {}) => ({ name: "Las Vegas Raiders", kind: "team", ask_cents: 3100, sold_cents: null, room_cents: 2850, room_n: 27, card_cents: 2400, card_coverage: 0.62, max_bid_cents: 2400, ...o });
const board = (o: Record<string, unknown> = {}) => ({
  break_id: "6155252", url: "https://www.whatnot.com/live/x", seller: "zo20rips", title: "t", product: "2026 Topps Inception", box_kind: "hobby", boxes: 4,
  mechanic: "list", currency: "EUR", starts_at: "2026-11-22T19:00:00Z", sold_out: false, box_cost_cents: 21900, model: "m", priced_at: "2026-11-21T22:00:00Z",
  spots: [spot()], ...o,
});
const push = (boards: unknown[], version: unknown = 1) => ({ version, boards });
const errs = (p: unknown): string => { const v = validateIngest(p); assert.equal(v.ok, false); return v.ok ? "" : v.errors.join(" | "); };

// ---- validation -------------------------------------------------------------------------------------

test("validate: the contract example is accepted and normalised", () => {
  const v = validateIngest(push([board()]));
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.equal(v.boards[0].discount, 0);
  assert.equal(v.boards[0].volatile, false);
  assert.equal(v.boards[0].status, null);
  assert.equal(v.boards[0].spots[0].card_cents, 2400);
});

test("validate: an unknown or missing version is refused", () => {
  assert.match(errs(push([board()], 2)), /unsupported version 2/);
  assert.match(errs({ boards: [board()] }), /unsupported version undefined/);
  assert.match(errs(push([board()], "1")), /unsupported version "1"/);
});

test("validate: not an object, no boards, too many boards", () => {
  assert.match(errs(null), /JSON object/);
  assert.match(errs([]), /JSON object/);
  assert.match(errs(push([])), /non-empty/);
  assert.match(errs(push(Array.from({ length: 51 }, (_, i) => board({ break_id: `b${i}` })))), /at most 50/);
});

test("validate: a malformed board names the board and the reason", () => {
  assert.match(errs(push([board({ seller: "" })])), /boards\[0\] \(break 6155252\): seller must be a non-empty string/);
  assert.match(errs(push([board({ boxes: 0 })])), /boxes must be a whole number/);
  assert.match(errs(push([board({ boxes: 2.5 })])), /boxes must be a whole number/);
  assert.match(errs(push([board({ mechanic: "raffle" })])), /mechanic must be one of/);
  assert.match(errs(push([board({ currency: "eur" })])), /currency/);
  assert.match(errs(push([board({ priced_at: "yesterday" })])), /priced_at/);
  assert.match(errs(push([board({ starts_at: "soon" })])), /starts_at/);
  assert.match(errs(push([board({ break_id: "a b" })])), /break_id may only/);
  assert.match(errs(push([board({ url: "javascript:alert(1)" })])), /http\(s\)/);
  assert.match(errs(push([board({ box_cost_cents: 219.5 })])), /box_cost_cents must be a whole number of cents/);
  assert.match(errs(push([board({ discount: 1 })])), /discount/);
  assert.match(errs(push([board({ classification: "guess" })])), /classification/);
  assert.match(errs(push(["nope"])), /must be an object/);
});

test("validate: a duplicate break id inside one push is refused", () => {
  assert.match(errs(push([board(), board()])), /appears twice/);
});

test("validate: an empty or missing spots array is refused (edge case 10)", () => {
  assert.match(errs(push([board({ spots: [] })])), /spots must be a non-empty array/);
  assert.match(errs(push([board({ spots: undefined })])), /spots must be a non-empty array/);
});

test("validate: spot money is whole cents, null is legal, kind is checked, coverage is 0-1", () => {
  assert.match(errs(push([board({ spots: [spot({ ask_cents: 31.5 })] })])), /spots\[0\]: ask_cents must be a whole number of cents/);
  assert.match(errs(push([board({ spots: [spot({ room_cents: -1 })] })])), /room_cents/);
  assert.match(errs(push([board({ spots: [spot({ kind: "mystery" })] })])), /kind must be one of/);
  assert.match(errs(push([board({ spots: [spot({ card_coverage: 1.5 })] })])), /card_coverage/);
  assert.match(errs(push([board({ spots: [spot(), "x"] })])), /spots\[1\] must be an object/);
  const v = validateIngest(push([board({ spots: [spot({ card_cents: null, card_coverage: null, max_bid_cents: null, ask_cents: null, sold_cents: 2000 })] })]));
  assert.ok(v.ok);
});

test("validate: the extras (status, volatile, classification, discount, per-spot product, division) pass through", () => {
  const v = validateIngest(push([board({ status: "LIVE", volatile: true, classification: "category-inherited", discount: 0.2, spots: [spot({ product: "2026 Topps Chrome", kind: "division", name: "AFC North" })] })]));
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.equal(v.boards[0].status, "live");
  assert.equal(v.boards[0].volatile, true);
  assert.equal(v.boards[0].discount, 0.2);
  assert.equal(v.boards[0].spots[0].product, "2026 Topps Chrome");
});

test("validate: one bad board rejects the whole push (never partial)", () => {
  const v = validateIngest(push([board(), board({ break_id: "2", boxes: 0 })]));
  assert.equal(v.ok, false);
});

// ---- edge, flags, discount -------------------------------------------------------------------------

test(".20 discount: effective ask is rounded half up and shown only when a discount exists", () => {
  assert.equal(effectiveAsk(3100, 0.2), 2480);
  assert.equal(effectiveAsk(1005, 0.2), 804);
  assert.equal(effectiveAsk(1, 0.5), 1); // 0.5 rounds up
  assert.equal(effectiveAsk(3100, 0), 3100);
  assert.equal(effectiveAsk(null, 0.2), null);
  assert.ok(hasDiscount(0.2));
  assert.ok(!hasDiscount(0));
  assert.ok(!hasDiscount(null));
});

test("edge: max bid minus the effective ask; sold spots use the sold price", () => {
  assert.equal(edge(spot({ max_bid_cents: 3000 })), -100);
  assert.equal(edge(spot({ max_bid_cents: 3000 }), 0.2), 520); // 3000 - 2480
  assert.equal(edge(spot({ max_bid_cents: 3000, sold_cents: 2500, ask_cents: 9999 }), 0.2), 500);
  assert.equal(edge(spot({ ask_cents: null }), 0), null);
});

test("max bid falls back to room price minus the margin when the harness sent none", () => {
  assert.equal(maxBid(spot({ max_bid_cents: null })), 2850 - FALLBACK_MARGIN_CENTS);
  assert.equal(maxBid(spot({ max_bid_cents: null, room_cents: 100 })), 0);
  assert.equal(maxBid(spot({ max_bid_cents: null, room_cents: null })), null);
  assert.equal(maxBid(spot({ max_bid_cents: 0 })), 0);
});

test("buy flag: edge > 0 on an open, priced spot", () => {
  assert.ok(isBuyFlag(spot({ max_bid_cents: 3200 })));
  assert.ok(!isBuyFlag(spot({ max_bid_cents: 3100 }))); // edge 0 is not a buy
  assert.ok(isBuyFlag(spot({ max_bid_cents: 3000 }), 0.2)); // the discount turns it into a buy
  assert.ok(!isBuyFlag(spot({ max_bid_cents: 3000 }), 0));
});

test("buy flag: never on a null card value, a sold spot, or a cancelled board (edge cases 2, 5)", () => {
  const cheap = { ask_cents: 100, room_cents: 5000, max_bid_cents: 4000 };
  assert.ok(isUnpriced(spot({ card_cents: null })));
  assert.ok(!isBuyFlag(spot({ ...cheap, card_cents: null })));
  assert.ok(!isBuyFlag(spot({ ...cheap, sold_cents: 100 })));
  assert.ok(!isBuyFlag(spot(cheap), 0, "cancelled"));
  assert.ok(isBuyFlag(spot(cheap), 0, "live"));
});

test("sortByEdge: best edge first, no edge last, ties keep the board order, the input is untouched", () => {
  const rows = [
    { idx: 0, ...spot({ ask_cents: 2000, max_bid_cents: 2100 }) }, // +100
    { idx: 1, ...spot({ ask_cents: null }) },                      // none
    { idx: 2, ...spot({ ask_cents: 2000, max_bid_cents: 2500 }) }, // +500
    { idx: 3, ...spot({ ask_cents: 2000, max_bid_cents: 2100 }) }, // +100
  ];
  assert.deepEqual(sortByEdge(rows).map((r) => r.idx), [2, 0, 3, 1]);
  assert.deepEqual(rows.map((r) => r.idx), [0, 1, 2, 3]);
});

// ---- ratio ------------------------------------------------------------------------------------------

test("whole-board ratio: total asks / (boxes x box cost)", () => {
  const spots = [{ ask_cents: 30000 }, { ask_cents: 30000 }, { ask_cents: null, sold_cents: 27600 }];
  assert.equal(wholeBoardRatio(spots, 4, 21900), 87600 / (4 * 21900));
  assert.equal(wholeBoardRatio(spots, 4, null), null);
  assert.equal(wholeBoardRatio(spots, 4, 0), null);
  assert.equal(wholeBoardRatio(spots, 0, 21900), null);
  assert.equal(wholeBoardRatio([], 4, 21900), 0);
});

// ---- staleness --------------------------------------------------------------------------------------

test("stale-data warning: over 2 h is stale, exactly 2 h is not, a live (volatile) board goes stale after minutes", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const at = (ms: number) => new Date(now - ms).toISOString();
  assert.equal(staleness(at(STALE_MS), false, now).stale, false);
  assert.equal(staleness(at(STALE_MS + 1000), false, now).stale, true);
  assert.equal(staleness(at(STALE_MS - 1000), false, now).stale, false);
  assert.equal(staleness(at(STALE_VOLATILE_MS + 1000), true, now).stale, true);
  assert.equal(staleness(at(STALE_VOLATILE_MS + 1000), false, now).stale, false);
  assert.equal(staleness(at(-5000), false, now).ageMs, 0); // a clock a bit ahead is never negative
});

test("age labels", () => {
  assert.equal(ageLabel(10_000), "just now");
  assert.equal(ageLabel(5 * 60_000), "5 min ago");
  assert.equal(ageLabel(135 * 60_000), "2 h 15 min ago");
  assert.equal(ageLabel(3 * 24 * 3_600_000), "3 days ago");
});

// ---- list scope, links, money -----------------------------------------------------------------------

test("boards list scope: upcoming/live only", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const b = (o: object) => ({ status: null, sold_out: false, starts_at: null, ...o });
  assert.ok(isUpcomingOrLive(b({ status: "live" }), now));
  assert.ok(isUpcomingOrLive(b({ status: "scheduled" }), now));
  assert.ok(!isUpcomingOrLive(b({ status: "completed" }), now));
  assert.ok(!isUpcomingOrLive(b({ status: "cancelled" }), now));
  assert.ok(isUpcomingOrLive(b({ starts_at: "2026-12-17T19:00:00Z" }), now));
  assert.ok(isUpcomingOrLive(b({ starts_at: "2026-12-16T09:00:00Z" }), now));
  assert.ok(!isUpcomingOrLive(b({ starts_at: "2026-12-10T09:00:00Z" }), now));
  assert.ok(!isUpcomingOrLive(b({ sold_out: true, starts_at: "2026-12-17T19:00:00Z" }), now));
});

test("parseBreakId: a whatnot link, a bare id, nothing else", () => {
  assert.deepEqual(parseBreakId("6155252"), { breakId: "6155252", url: null });
  assert.deepEqual(parseBreakId(" https://www.whatnot.com/live/6155252?x=1 "), { breakId: "6155252", url: "https://www.whatnot.com/live/6155252?x=1" });
  assert.equal(parseBreakId("https://www.whatnot.com/live/6155252/")?.breakId, "6155252");
  assert.equal(parseBreakId("https://evil.test/live/6155252"), null);
  assert.equal(parseBreakId("https://notwhatnot.com/live/6155252"), null);
  assert.equal(parseBreakId("ftp://whatnot.com/live/6155252"), null);
  assert.equal(parseBreakId("https://www.whatnot.com/"), null);
  assert.equal(parseBreakId("not a link"), null);
  assert.equal(parseBreakId(""), null);
});

test("money is shown in the board's own currency, no conversion", () => {
  assert.match(moneyIn(3100, "EUR"), /31,00\s€/);
  assert.match(moneyIn(3100, "USD"), /31,00\s\$/);
  assert.equal(moneyIn(null, "EUR"), "—");
});

test("settleBuys: a live or completed board counts every buy as spend", () => {
  const buys = [{ price_cents: 3000, refund_confirmed: false }, { price_cents: 1200, refund_confirmed: true }];
  for (const st of [null, "scheduled", "live", "completed"]) assert.deepEqual(settleBuys(buys, st), { spentCents: 4200, owedCents: 0, refundedCents: 0 });
});

test("settleBuys: cancelled board, refund NOT confirmed: excluded from profit, shown as owed", () => {
  for (const st of ["cancelled", "canceled", "refunded"]) assert.deepEqual(settleBuys([{ price_cents: 3000, refund_confirmed: false }], st), { spentCents: 0, owedCents: 3000, refundedCents: 0 });
});

test("settleBuys: cancelled board, refund confirmed: no spend, no money owed, counted as refunded", () => {
  assert.deepEqual(settleBuys([{ price_cents: 3000, refund_confirmed: true }], "cancelled"), { spentCents: 0, owedCents: 0, refundedCents: 3000 });
});

test("settleBuys: mixed refund states on one cancelled board are split per spot", () => {
  const r = settleBuys([{ price_cents: 3000, refund_confirmed: true }, { price_cents: 500, refund_confirmed: false }], "cancelled");
  assert.deepEqual(r, { spentCents: 0, owedCents: 500, refundedCents: 3000 });
});
