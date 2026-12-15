import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  applyNote, cardSalePrice, countOutcomes, editFormProblem, outcomeLines, planDelete, planEdit, planMarkSold, pruneSelection, selectAllIds,
  selectedCards, summarize, toggleIds, type BulkCard, type Guards,
} from "./massActions.ts";
import { loadGuards, runDelete, runEdit, runMarkSold } from "./massRun.ts";

const card = (i: number, over: Partial<BulkCard> = {}): BulkCard => ({
  id: `c${i}`, player_names: `Player ${i}`, card_number: String(i), status: "in_stock", lot_id: null, notes: null,
  updated_at: "2026-12-01T00:00:00Z", list_price_cents: null, comp_cents: 500, estimate_cents: null, ...over,
});
const guards = (over: Partial<{ lots: string[]; drafts: string[]; sales: string[] }> = {}): Guards => ({
  liveLotIds: new Set(over.lots ?? []), draftCardIds: new Set(over.drafts ?? []), saleCardIds: new Set(over.sales ?? []),
});

// --- selection state -------------------------------------------------------------------------------------

test("selection: toggling a group ticks all, then unticks all; a half-ticked group ticks all", () => {
  const a = toggleIds(new Set(), ["c1", "c2"]);
  assert.deepEqual([...a], ["c1", "c2"]);
  assert.equal(toggleIds(a, ["c1", "c2"]).size, 0);
  assert.deepEqual([...toggleIds(new Set(["c1"]), ["c1", "c2"])].sort(), ["c1", "c2"]);
  assert.equal(toggleIds(new Set(["x"]), []).size, 1, "an empty group changes nothing");
});

test("selection: select-all takes exactly the filtered ids; pruning follows the view", () => {
  const filtered = ["c1", "c2", "c3"];
  assert.deepEqual([...selectAllIds(filtered)], filtered);
  const sel = new Set(["c1", "c2", "gone"]);
  assert.deepEqual([...pruneSelection(sel, ["c2", "c3"])], ["c2"], "ids outside the view drop out");
  assert.deepEqual(selectedCards([card(1), card(2), card(3)], new Set(["c3", "c1"])).map((c) => c.id), ["c1", "c3"]);
});

// --- delete: guarded skips and the sold exclusion --------------------------------------------------------

test("delete: lot members and live drafts are skipped with their reason, the rest go", () => {
  const cards = [card(1), card(2, { lot_id: "L1" }), card(3, { lot_id: "L1" }), card(4), card(5)];
  const plan = planDelete(cards, guards({ lots: ["L1"], drafts: ["c4"] }), { includeSold: false });
  assert.deepEqual(plan.todo.map((c) => c.id), ["c1", "c5"]);
  assert.deepEqual(plan.skipped.map((o) => o.result === "skipped" && [o.id, o.reason]), [["c2", "in_lot"], ["c3", "in_lot"], ["c4", "live_draft"]]);
});

test("delete: a card whose lot is already sold is not 'in a lot' (the lot is over)", () => {
  const plan = planDelete([card(1, { lot_id: "L9" })], guards(), { includeSold: false });
  assert.equal(plan.todo.length, 1);
});

test("delete: sold cards are excluded by default and only included on the explicit override", () => {
  const cards = [card(1), card(2, { status: "sold" }), card(3, { status: "sold" })];
  const normal = planDelete(cards, guards(), { includeSold: false });
  assert.deepEqual(normal.todo.map((c) => c.id), ["c1"]);
  assert.equal(normal.soldIncluded, 0);
  assert.deepEqual(normal.skipped.map((o) => o.result === "skipped" && o.reason), ["sold", "sold"]);
  const over = planDelete(cards, guards(), { includeSold: true });
  assert.deepEqual(over.todo.map((c) => c.id), ["c1", "c2", "c3"]);
  assert.equal(over.soldIncluded, 2);
});

test("delete: the override never beats a lot or draft guard", () => {
  const plan = planDelete([card(1, { status: "sold", lot_id: "L1" }), card(2, { status: "sold" })], guards({ lots: ["L1"], drafts: ["c2"] }), { includeSold: true });
  assert.equal(plan.todo.length, 0);
  assert.deepEqual(plan.skipped.map((o) => o.result === "skipped" && o.reason), ["in_lot", "live_draft"]);
});

// --- summary counts --------------------------------------------------------------------------------------

test("summary: the brief's sentence, 9 deleted and 3 skipped for 2 lots and 1 draft", () => {
  const cards = [...Array.from({ length: 9 }, (_, i) => card(i)), card(20, { lot_id: "L" }), card(21, { lot_id: "L" }), card(22)];
  const plan = planDelete(cards, guards({ lots: ["L"], drafts: ["c22"] }), { includeSold: false });
  const outcomes = [...plan.todo.map((c) => ({ id: c.id, label: "x", result: "done" as const })), ...plan.skipped];
  assert.equal(summarize("deleted", outcomes), "deleted 9, skipped 3 (2 in lots, 1 live draft)");
});

test("summary: singular forms, failures named, zero skipped omitted, zero done still said", () => {
  const sk = (reason: "in_lot" | "live_draft") => ({ id: "a", label: "a", result: "skipped" as const, reason });
  assert.equal(summarize("deleted", [sk("in_lot"), sk("live_draft")]), "deleted 0, skipped 2 (1 in a lot, 1 live draft)");
  const ok = { id: "a", label: "a", result: "done" as const };
  assert.equal(summarize("edited", [ok, ok]), "edited 2");
  assert.equal(summarize("marked sold", [ok, { id: "b", label: "b", result: "failed", detail: "boom" }]), "marked sold 1, failed 1");
  assert.deepEqual(countOutcomes([ok, sk("in_lot"), sk("in_lot")]), { done: 1, skipped: 2, failed: 0, byReason: { in_lot: 2 } });
});

test("summary: per-card lines list failures and skips before successes", () => {
  const lines = outcomeLines([{ id: "a", label: "A #1", result: "done" }, { id: "b", label: "B #2", result: "skipped", reason: "in_lot" }, { id: "c", label: "C #3", result: "failed", detail: "boom" }]);
  assert.match(lines[0], /^C #3: failed, boom/);
  assert.match(lines[1], /^B #2: skipped, it is part of a live lot/);
  assert.equal(lines[2], "A #1: done");
});

// --- mark sold -------------------------------------------------------------------------------------------

test("mark sold: card_price creates a sale at list > comp > estimate; no price is skipped", () => {
  assert.equal(cardSalePrice({ list_price_cents: 900, comp_cents: 500, estimate_cents: 100 }), 900);
  assert.equal(cardSalePrice({ list_price_cents: null, comp_cents: 500, estimate_cents: 100 }), 500);
  assert.equal(cardSalePrice({ list_price_cents: null, comp_cents: null, estimate_cents: 100 }), 100);
  assert.equal(cardSalePrice({ list_price_cents: null, comp_cents: null, estimate_cents: null }), null);
  const plan = planMarkSold([card(1), card(2, { comp_cents: null })], guards(), { kind: "card_price" });
  assert.deepEqual(plan.todo.map((i) => [i.card.id, i.saleCents]), [["c1", 500]]);
  assert.deepEqual(plan.skipped.map((o) => o.result === "skipped" && o.reason), ["no_price"]);
});

test("mark sold: fixed price for all; a card with a sale gets the status flip only; status_only records no sale", () => {
  const cards = [card(1), card(2)];
  const fixed = planMarkSold(cards, guards({ sales: ["c2"] }), { kind: "fixed", cents: 250 });
  assert.deepEqual(fixed.todo.map((i) => [i.card.id, i.saleCents]), [["c1", 250], ["c2", null]]);
  const none = planMarkSold(cards, guards(), { kind: "status_only" });
  assert.deepEqual(none.todo.map((i) => i.saleCents), [null, null]);
});

test("mark sold: lot members, live drafts and already-sold cards are skipped", () => {
  const plan = planMarkSold([card(1, { lot_id: "L" }), card(2), card(3, { status: "sold" }), card(4)], guards({ lots: ["L"], drafts: ["c2"] }), { kind: "card_price" });
  assert.deepEqual(plan.todo.map((i) => i.card.id), ["c4"]);
  assert.deepEqual(plan.skipped.map((o) => o.result === "skipped" && o.reason), ["in_lot", "live_draft", "already_sold"]);
});

// --- edit ------------------------------------------------------------------------------------------------

test("edit: the form needs a field; 'sold' and price fields are not offered", () => {
  assert.match(editFormProblem({ status: null, note: null })!, /Choose/);
  assert.match(editFormProblem({ status: null, note: { text: "  ", mode: "replace" } })!, /Choose/);
  assert.match(editFormProblem({ status: "sold", note: null })!, /Mark sold/);
  assert.equal(editFormProblem({ status: "personal", note: null }), null);
});

test("edit: note append vs replace", () => {
  assert.equal(applyNote("a", { text: "b", mode: "append" }), "a\nb");
  assert.equal(applyNote(null, { text: "b", mode: "append" }), "b");
  assert.equal(applyNote("a", { text: "b", mode: "replace" }), "b");
});

test("edit: status skips lot members and sold cards, unchanged cards are named, notes still apply to lot members", () => {
  const cards = [card(1), card(2, { lot_id: "L" }), card(3, { status: "sold" }), card(4, { status: "personal" })];
  const status = planEdit(cards, guards({ lots: ["L"] }), { status: "personal", note: null });
  assert.deepEqual(status.todo.map((i) => [i.card.id, i.patch]), [["c1", { status: "personal" }]]);
  assert.deepEqual(status.skipped.map((o) => o.result === "skipped" && o.reason), ["in_lot", "sold", "unchanged"]);
  const note = planEdit(cards, guards({ lots: ["L"] }), { status: null, note: { text: "box 3", mode: "replace" } });
  assert.equal(note.todo.length, 4, "a note does not change status, so lot members and sold cards may take it");
});

// --- the database side, with a fake client ---------------------------------------------------------------

type Call = { table: string; op: string; eq: [string, unknown][]; payload?: unknown };
function fakeDb(handler: (c: Call) => { data?: unknown; error?: { message: string } | null }) {
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, op: "select", eq: [] };
      const b: Record<string, unknown> = {
        select: () => b, delete: () => { call.op = "delete"; return b; },
        update: (p: unknown) => { call.op = "update"; call.payload = p; return b; },
        insert: (p: unknown) => { call.op = "insert"; call.payload = p; return b; },
        eq: (k: string, v: unknown) => { call.eq.push([k, v]); return b; },
        in: (k: string, v: unknown) => { call.eq.push([k, v]); return b; },
        single: () => b,
        then: (res: (v: unknown) => void) => { calls.push(call); res({ error: null, ...handler(call) }); },
      };
      return b;
    },
  } as unknown as Pick<SupabaseClient, "from">;
  return { db, calls };
}

test("run: delete carries the stale guard; an updated row is reported stale, not deleted, not failed", async () => {
  const { db, calls } = fakeDb((c) => ({ data: c.eq.some(([k, v]) => k === "id" && v === "c2") ? [] : [{ id: "x" }] }));
  const out = await runDelete(db, [card(1), card(2)]);
  assert.deepEqual(calls[0].eq, [["id", "c1"], ["updated_at", "2026-12-01T00:00:00Z"]]);
  assert.deepEqual(out.map((o) => o.result === "skipped" ? o.reason : o.result), ["done", "stale"]);
  assert.equal(summarize("deleted", out), "deleted 1, skipped 1 (1 changed meanwhile, reload)");
});

test("run: one card's database error is a per-card failure; the batch carries on", async () => {
  const { db } = fakeDb((c) => c.eq.some(([, v]) => v === "c1") ? { error: { message: "nope" } } : { data: [{ id: "x" }] });
  const out = await runEdit(db, [{ card: card(1), patch: { notes: "n" } }, { card: card(2), patch: { notes: "n" } }]);
  assert.deepEqual(out.map((o) => o.result), ["failed", "done"]);
});

test("run: mark sold writes the sale, flips the status under the guard, and rolls the sale back when the flip loses", async () => {
  const { db, calls } = fakeDb((c) => {
    if (c.table === "sales" && c.op === "insert") return { data: { id: "sale-1" } };
    if (c.table === "cards") return { data: [] };
    return {};
  });
  const out = await runMarkSold(db, [{ card: card(1), saleCents: 500 }], { channel: "show", date: "2026-12-15" });
  assert.equal(out[0].result === "skipped" && out[0].reason, "stale");
  assert.deepEqual(calls.map((c) => `${c.table}.${c.op}`), ["sales.insert", "cards.update", "sales.delete"]);
  assert.deepEqual(calls[0].payload, { card_id: "c1", channel: "show", sold_at: "2026-12-15", price_cents: 500, fees_cents: 0, shipping_cents: 0 });
  assert.deepEqual(calls[2].eq, [["id", "sale-1"]]);
});

test("run: mark sold without a sale record only flips the status", async () => {
  const { db, calls } = fakeDb(() => ({ data: [{ id: "x" }] }));
  const out = await runMarkSold(db, [{ card: card(1), saleCents: null }], { channel: "other", date: "2026-12-15" });
  assert.equal(out[0].result, "done");
  assert.deepEqual(calls.map((c) => `${c.table}.${c.op}`), ["cards.update"]);
});

test("guards: only draft/listed lots and draft/active/listed listings count; sales are collected", async () => {
  const { db } = fakeDb((c) => {
    if (c.table === "lots") return { data: [{ id: "L1", status: "draft" }, { id: "L2", status: "sold" }] };
    if (c.table === "listings") return { data: [{ card_id: "c1", status: "draft" }, { card_id: "c2", status: "ended" }, { card_id: "c3", status: null }] };
    return { data: [{ card_id: "c2" }] };
  });
  const g = await loadGuards(db, [card(1, { lot_id: "L1" }), card(2, { lot_id: "L2" }), card(3)]);
  assert.deepEqual([...g.liveLotIds], ["L1"]);
  assert.deepEqual([...g.draftCardIds], ["c1"]);
  assert.deepEqual([...g.saleCardIds], ["c2"]);
});

test("guards: a failed lookup throws instead of guessing", async () => {
  const { db } = fakeDb(() => ({ error: { message: "down" } }));
  await assert.rejects(loadGuards(db, [card(1)]), /Could not check the eBay drafts: down/);
});
