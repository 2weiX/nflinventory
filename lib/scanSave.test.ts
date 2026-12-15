// The scan page's save path: the double-click guard and what an unverified (free-text) save writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { InFlight } from "./inFlight.ts";
import { canConfirm, unverifiedCard, type ReviewForm } from "./scanReview.ts";
import { duplicateCardRow } from "./cardCopy.ts";

test("InFlight: a second click while the first is saving does nothing", async () => {
  const g = new InFlight<number>();
  let saves = 0;
  let release!: () => void;
  const first = g.once(1, () => new Promise<string>((r) => { saves++; release = () => r("id-1"); }));
  const second = await g.once(1, async () => { saves++; return "id-dup"; });
  assert.deepEqual(second, { ran: false });
  assert.equal(g.has(1), true);
  assert.equal(g.start(1), false);
  release();
  assert.deepEqual(await first, { ran: true, value: "id-1" });
  assert.equal(saves, 1, "the card was saved once");
  assert.equal(g.has(1), false, "released afterwards, so a failed save can be retried");
});

test("InFlight: different cards save independently, and a throwing save still releases its key", async () => {
  const g = new InFlight<number>();
  const [a, b] = await Promise.all([g.once(1, async () => "a"), g.once(2, async () => "b")]);
  assert.deepEqual([a, b], [{ ran: true, value: "a" }, { ran: true, value: "b" }]);
  await assert.rejects(g.once(3, async () => { throw new Error("db down"); }), /db down/);
  assert.equal(g.has(3), false);
  assert.deepEqual(await g.once(3, async () => "retry"), { ran: true, value: "retry" });
  assert.deepEqual([...g.snapshot()], []);
});

const form: ReviewForm = {
  year: "2026", brand: " Topps ", set_name: "Chrome", subset: "", card_number: " 101 ", player_names: " Caleb Williams ", parallel: "Gold",
  serial_to: "50", serial_number: "07", color: "", insert_name: "", team: " ", jersey_number: "", is_rookie: true, is_auto: false, is_patch: false,
} as ReviewForm;

test("unverifiedCard: trims, nulls blanks, reads serials as numbers, and is flagged unverified", () => {
  const c = unverifiedCard(form);
  assert.equal(c.unverified, true);
  assert.deepEqual([c.year, c.brand, c.card_number, c.player_names, c.subset, c.team], [2026, "Topps", "101", "Caleb Williams", null, null]);
  assert.deepEqual([c.serial_to, c.serial_number], [50, 7]);
});

test("unverifiedCard: junk numbers become null instead of NaN or a wrong year", () => {
  const c = unverifiedCard({ ...form, year: "20x6", serial_to: "fifty", serial_number: "-3" });
  assert.deepEqual([c.year, c.serial_to, c.serial_number], [null, null, null]);
  assert.equal(unverifiedCard({ ...form, year: "202" }).year, null);
});

test("canConfirm: both a card number and a player are needed to save", () => {
  assert.equal(canConfirm(form), true);
  assert.equal(canConfirm({ ...form, card_number: " " }), false);
  assert.equal(canConfirm({ ...form, player_names: "" }), false);
});

test("duplicating an unverified card keeps it unverified and drops identity and ownership", () => {
  const copy = duplicateCardRow({ id: "c1", user_id: "u", created_at: "t", updated_at: "t", unverified: true, status: "sold", player_names: "A" }) as Record<string, unknown>;
  assert.equal(copy.unverified, true);
  assert.equal(copy.status, "in_stock");
  assert.ok(!("id" in copy) && !("user_id" in copy));
});
