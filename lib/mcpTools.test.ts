import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callTool, centsToDollars, dollarsToCents, parseCardFields, parseChecklist, scanDeps, summarize, TOOLS, yearInZone } from "./mcpTools.ts";
import { ScanError } from "./cardScan.ts";
import { handleMessage } from "./mcpServer.ts";

type Op = { method: string; args: unknown[] };
type Call = { table: string; ops: Op[] };
type Result = { data?: unknown; error?: { message: string } | null; count?: number };

/** Stub Supabase client: records each query chain and answers from `respond`. */
function fakeDb(respond: (c: Call) => Result) {
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, ops: [] };
      calls.push(call);
      const b: Record<string, unknown> = {};
      for (const m of ["select", "insert", "update", "delete", "eq", "in", "ilike", "or", "not", "is", "gte", "lt", "order", "limit", "range", "single", "maybeSingle"]) {
        b[m] = (...args: unknown[]) => {
          call.ops.push({ method: m, args });
          return b;
        };
      }
      b.then = (resolve: (v: unknown) => unknown) => {
        const r = respond(call);
        return Promise.resolve({ data: r.data ?? null, error: r.error ?? null, count: r.count }).then(resolve);
      };
      return b;
    },
  };
  return { db: db as unknown as SupabaseClient, calls };
}
const op = (c: Call, m: string) => c.ops.find((o) => o.method === m);
const ID = "11111111-1111-4111-8111-111111111111";

test("dollars to cents", () => {
  assert.equal(dollarsToCents(160), 16000);
  assert.equal(dollarsToCents("$1,234.50"), 123450);
  assert.equal(dollarsToCents(0.29), 29);
  assert.equal(centsToDollars(17500), 175);
  assert.equal(centsToDollars(null), null);
  for (const bad of [-1, "abc", "0x10", "1e3", "-5", "1.005", "$", ".5", "", NaN, 1.005, null as unknown, {}]) {
    assert.throws(() => dollarsToCents(bad, "price"), /price/, String(bad));
  }
});

test("card field validation", () => {
  assert.deepEqual(parseCardFields({ year: 2026, cost: 1.5, is_auto: true, notes: "  hi " }), { year: 2026, cost_cents: 150, is_auto: true, notes: "hi" });
  assert.throws(() => parseCardFields({ year: "2026" }), /year/);
  assert.throws(() => parseCardFields({ status: "gone" }), /status must be one of/);
  assert.throws(() => parseCardFields({ serial_to: 99, serial_number: 100 }), /serial_number/);
  assert.throws(() => parseCardFields({ estimate: -5 }), /negative/);
});

test("tools/list returns the seven contract tools plus fill_checklist (#38) and scan_card (#42)", async () => {
  const { db } = fakeDb(() => ({}));
  const r = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, db);
  const names = ((r as { result: { tools: { name: string }[] } }).result.tools).map((t) => t.name);
  assert.deepEqual(names, ["search_cards", "get_card", "add_card", "update_card", "set_status", "record_sale", "inventory_summary", "fill_checklist", "scan_card"]);
  assert.equal(TOOLS.length, 9);
});

test("search_cards applies filters and returns dollars", async () => {
  const { db, calls } = fakeDb(() => ({ data: [{ id: ID, player_names: "Fernando Mendoza", status: "in_stock", comp_cents: 17500, estimate_cents: null }], count: 1 }));
  const out = (await callTool("search_cards", { query: "Mendoza", status: "in_stock", has_epid: false, limit: 5 }, db)) as { total_matches: number; cards: Record<string, unknown>[] };
  assert.equal(out.total_matches, 1);
  assert.equal(out.cards[0].comp, 175);
  assert.equal(out.cards[0].comp_cents, undefined);
  assert.deepEqual(op(calls[0], "eq")?.args, ["status", "in_stock"]);
  assert.deepEqual(op(calls[0], "limit")?.args, [5]);
  assert.match(String(op(calls[0], "or")?.args[0]), /player_names\.ilike\.%Mendoza%/);
  await assert.rejects(callTool("search_cards", { limit: 1000 }, db), /limit/);
});

test("search_cards neutralises filter syntax in the query", async () => {
  const { db, calls } = fakeDb(() => ({ data: [] }));
  await callTool("search_cards", { query: "a),status.eq.sold" }, db);
  const filters = calls[0].ops.filter((o) => o.method === "or").map((o) => String(o.args[0]));
  for (const f of filters) assert.equal(f.split(",").length, 6, f); // exactly the six columns we wrote
});

test("get_card returns card, sales and listings", async () => {
  const { db } = fakeDb((c) => ({
    data: c.table === "cards" ? { id: ID, user_id: "u", card_number: "151", cost_cents: 500 } : c.table === "sales" ? [{ id: "s1", price_cents: 4000, fees_cents: 0 }] : [],
  }));
  const out = (await callTool("get_card", { card_id: ID }, db)) as { card: Record<string, unknown>; sales: Record<string, unknown>[]; listings: unknown[] };
  assert.equal(out.card.cost, 5);
  assert.equal(out.card.user_id, undefined);
  assert.equal(out.sales[0].price, 40);
  await assert.rejects(callTool("get_card", { card_id: "nope" }, db), /uuid/);
  const none = fakeDb(() => ({ data: null }));
  await assert.rejects(callTool("get_card", { card_id: ID }, none.db), /No card/);
});

test("add_card validates and stores cents", async () => {
  const { db, calls } = fakeDb(() => ({ data: { id: ID, card_number: "151", player_names: "Fernando Mendoza", estimate_cents: 16000 } }));
  const out = (await callTool("add_card", { card_number: "151", player_names: "Fernando Mendoza", year: 2026, brand: "Topps", set_name: "Flagship", serial_to: 150, estimate: 160 }, db)) as { id: string; card: Record<string, unknown> };
  assert.equal(out.id, ID);
  assert.equal(out.card.estimate, 160);
  assert.deepEqual(op(calls[0], "insert")?.args[0], { card_number: "151", player_names: "Fernando Mendoza", year: 2026, brand: "Topps", set_name: "Flagship", serial_to: 150, estimate_cents: 16000 });
  await assert.rejects(callTool("add_card", { player_names: "X" }, db), /card_number is required/);
  await assert.rejects(callTool("add_card", { card_number: "1", player_names: "X", grade: "10" }, db), /grader/);
  assert.equal(calls.filter((c) => c.table === "cards").length, 1, "bad input never reaches the database");
});

test("update_card sends only the given fields", async () => {
  const { db, calls } = fakeDb(() => ({ data: { id: ID, list_price_cents: 9900 } }));
  const out = (await callTool("update_card", { card_id: ID, list_price: 99 }, db)) as { card: Record<string, unknown> };
  assert.deepEqual(op(calls[0], "update")?.args[0], { list_price_cents: 9900 });
  assert.equal(out.card.list_price, 99);
  await assert.rejects(callTool("update_card", { card_id: ID }, db), /Nothing to change/);
  const none = fakeDb(() => ({ data: null }));
  await assert.rejects(callTool("update_card", { card_id: ID, notes: "x" }, none.db), /No card/);
});

test("set_status updates many and reports unknown ids", async () => {
  const other = "22222222-2222-4222-8222-222222222222";
  const { db, calls } = fakeDb(() => ({ data: [{ id: ID }] }));
  const out = await callTool("set_status", { card_ids: [ID, other, ID], status: "listed" }, db);
  assert.deepEqual(out, { updated: 1, not_found: [other] });
  assert.deepEqual(op(calls[0], "in")?.args, ["id", [ID, other]]);
  await assert.rejects(callTool("set_status", { card_ids: [], status: "listed" }, db), /1 to 100/);
  await assert.rejects(callTool("set_status", { card_ids: [ID], status: "lost" }, db), /status/);
});

test("record_sale stores cents, marks the card sold and returns profit", async () => {
  const { db, calls } = fakeDb((c) => {
    if (c.table === "cards" && op(c, "maybeSingle")) return { data: { id: ID, cost_cents: 500, status: "in_stock" } };
    if (c.table === "sales") return { data: { id: "s1", card_id: ID, price_cents: 17500, fees_cents: 2300, shipping_cents: 100 } };
    return {};
  });
  const out = (await callTool("record_sale", { card_id: ID, channel: "ebay", price: 175, fees: 23, shipping: 1, sold_at: "2026-11-28" }, db)) as { profit: number; card_status: string; sale: Record<string, unknown> };
  assert.equal(out.profit, 146); // 175 - 23 - 1 - 5
  assert.equal(out.card_status, "sold");
  const sale = calls.find((c) => c.table === "sales")!;
  assert.deepEqual(op(sale, "insert")?.args[0], { card_id: ID, channel: "ebay", price_cents: 17500, fees_cents: 2300, shipping_cents: 100, sold_at: "2026-11-28" });
  const upd = calls.find((c) => op(c, "update"))!;
  assert.deepEqual(op(upd, "update")?.args[0], { status: "sold" });
  await assert.rejects(callTool("record_sale", { card_id: ID, channel: "ebay" }, db), /price is required/);
  await assert.rejects(callTool("record_sale", { card_id: ID, channel: "bay", price: 1 }, db), /channel/);
  await assert.rejects(callTool("record_sale", { card_id: ID, channel: "ebay", price: 1, sold_at: "2026-02-30" }, db), /sold_at/);
});

test("record_sale refuses a card that is already sold", async () => {
  let sales = 0;
  const { db } = fakeDb((c) => {
    if (c.table === "cards" && op(c, "maybeSingle")) return { data: { id: ID, cost_cents: 500, status: "sold" } };
    if (c.table === "sales") sales++;
    return {};
  });
  await assert.rejects(callTool("record_sale", { card_id: ID, channel: "ebay", price: 10 }, db), /this card is already recorded as sold/);
  assert.equal(sales, 0);
});

test("record_sale removes the sale if the card can't be marked sold", async () => {
  const { db, calls } = fakeDb((c) => {
    if (c.table === "cards" && op(c, "maybeSingle")) return { data: { id: ID, cost_cents: null } };
    if (c.table === "sales" && op(c, "insert")) return { data: { id: "s1" } };
    if (c.table === "cards" && op(c, "update")) return { error: { message: "boom" } };
    return {};
  });
  await assert.rejects(callTool("record_sale", { card_id: ID, channel: "show", price: 10 }, db), /sale not saved/);
  assert.ok(calls.some((c) => c.table === "sales" && op(c, "delete")));
});

test("inventory_summary counts, values and year-to-date profit", async () => {
  const year = new Date().getUTCFullYear();
  const { db } = fakeDb((c) =>
    c.table === "cards"
      ? { data: [
          { status: "in_stock", year: 2026, brand: "Topps", set_name: "Flagship", comp_cents: 1000, estimate_cents: 500, cost_cents: 200 },
          { status: "in_stock", year: 2026, brand: "Topps", set_name: "Flagship", comp_cents: null, estimate_cents: 500, cost_cents: null },
          { status: "sold", year: 2026, brand: "Topps", set_name: "Inception", comp_cents: null, estimate_cents: null, cost_cents: 100 },
        ] }
      : { data: [{ sold_at: `${year}-03-01`, price_cents: 4000, fees_cents: 500, shipping_cents: 100, cost_cents: 1000, profit_cents: 2400 }] },
  );
  const out = (await callTool("inventory_summary", {}, db)) as ReturnType<typeof summarize>;
  assert.equal(out.total_cards, 3);
  assert.deepEqual(out.by_status.in_stock, { count: 2, value: 15, cost: 2 });
  assert.deepEqual(Object.keys(out.in_stock_by_set), ["2026 Topps Flagship"]);
  assert.equal(out.profit_year_to_date.profit, 24);
  assert.equal(out.profit_year_to_date.fees_and_shipping, 6);
});

test("protocol: initialize, notifications, bad input as tool errors", async () => {
  const { db } = fakeDb(() => ({}));
  const init = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, db);
  assert.equal((init as { result: { protocolVersion: string } }).result.protocolVersion, "2025-03-26");
  assert.equal(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, db), null);
  const bad = await handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "add_card", arguments: { card_number: "1" } } }, db);
  const r = (bad as { result: { isError: boolean; content: { text: string }[] } }).result;
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /player_names is required/);
  const unknown = await handleMessage({ jsonrpc: "2.0", id: 3, method: "nope" }, db);
  assert.equal((unknown as { error: { code: number } }).error.code, -32601);
});

test("update_card with a changed estimate writes a card_values row; unchanged or failed history does not matter", async () => {
  const mk = (insertFails: boolean) =>
    fakeDb((c) => {
      if (c.table === "cards" && op(c, "update")) return { data: { id: ID, estimate_cents: 9000, comp_cents: 5000 } };
      if (c.table === "cards") return { data: { estimate_cents: 8000, comp_cents: 5000 } };
      if (c.table === "card_values" && insertFails) return { error: { message: "rls" } };
      return {};
    });
  const a = mk(false);
  const out = (await callTool("update_card", { card_id: ID, estimate: 90, comp: 50, value_source: "football:pc" }, a.db)) as { card: Record<string, unknown> };
  assert.equal(out.card.estimate, 90);
  const vals = a.calls.filter((c) => c.table === "card_values");
  assert.equal(vals.length, 1); // comp is unchanged, so only the estimate is logged
  assert.deepEqual(op(vals[0], "insert")?.args[0], [{ card_id: ID, value_cents: 9000, source: "football:pc" }]);

  const d = mk(false);
  await callTool("update_card", { card_id: ID, estimate: 90 }, d.db);
  assert.equal((op(d.calls.find((c) => c.table === "card_values")!, "insert")?.args[0] as { source: string }[])[0].source, "mcp");

  const same = mk(false);
  await callTool("update_card", { card_id: ID, estimate: 80 }, same.db);
  assert.ok(!same.calls.some((c) => c.table === "card_values"));

  const bad = mk(true);
  await callTool("update_card", { card_id: ID, estimate: 90 }, bad.db); // must not throw
});

test("add_card with an estimate logs it in the value history", async () => {
  const { db, calls } = fakeDb((c) => (c.table === "cards" ? { data: { id: ID, estimate_cents: 16000 } } : {}));
  await callTool("add_card", { card_number: "1", player_names: "X", estimate: 160 }, db);
  const v = calls.find((c) => c.table === "card_values")!;
  assert.deepEqual(op(v, "insert")?.args[0], [{ card_id: ID, value_cents: 16000, source: "mcp" }]);
});

test("value_source is capped at 200 characters", async () => {
  const { valueSource } = await import("./mcpTools.ts");
  assert.equal(valueSource({ value_source: "x".repeat(500) }).length, 200);
  assert.equal(valueSource({}), "mcp");
});

test("update_card: a grade without a grader is refused unless the card already has one", async () => {
  const raw = fakeDb(() => ({ data: { grader: null } }));
  await assert.rejects(callTool("update_card", { card_id: ID, grade: "9" }, raw.db), /grade needs a grader/);
  assert.ok(!raw.calls.some((c) => c.ops.some((o) => o.method === "update")), "nothing was written");
  const graded = fakeDb((c) => ({ data: op(c, "update") ? { id: ID, grade: "9" } : { grader: "PSA" } }));
  await callTool("update_card", { card_id: ID, grade: "9" }, graded.db);
  assert.ok(graded.calls.some((c) => op(c, "update")));
  const both = fakeDb(() => ({ data: { id: ID } }));
  await callTool("update_card", { card_id: ID, grade: "9", grader: "BGS" }, both.db);
  assert.equal(both.calls.length, 1, "no extra lookup when the grader is passed");
});

test("inventory_summary pages card_profit with card_id as the tie-breaker", async () => {
  const { db, calls } = fakeDb(() => ({ data: [] }));
  await callTool("inventory_summary", {}, db);
  const profit = calls.find((c) => c.table === "card_profit")!;
  assert.deepEqual(profit.ops.filter((o) => o.method === "order").map((o) => o.args[0]), ["sold_at", "card_id"]);
});

test("the year follows the owner's timezone, not UTC", () => {
  const nye = new Date("2026-12-31T23:30:00Z"); // already 2027 in Berlin
  assert.equal(yearInZone(nye, "Europe/Berlin"), 2027);
  assert.equal(yearInZone(nye, "UTC"), 2026);
  assert.equal(yearInZone(nye, "Not/AZone"), 2026);
});

const CARDS = [{ card_no: "101", player_names: "Caleb Williams", team: "CHI", is_rookie: true }, { card_no: "7", player_names: "A B", parallel: "Gold", serial_to: 50 }];

test("parseChecklist: normalises the set key, defaults flags, rejects bad rows", () => {
  const rows = parseChecklist({ set_label: "2026 Topps Chrome", checklist_date: "2026-11-20", cards: CARDS }, "T");
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].set_key, rows[0].checklist_date, rows[0].is_rookie, rows[0].is_auto, rows[0].fetched_at], ["2026toppschrome", "2026-11-20", true, false, "T"]);
  assert.deepEqual([rows[1].parallel, rows[1].serial_to, rows[1].team], ["Gold", 50, null]);
  assert.throws(() => parseChecklist({ set_label: "!!!", cards: CARDS }, "T"), /set_label/);
  assert.throws(() => parseChecklist({ set_label: "S", cards: [] }, "T"), /non-empty/);
  assert.throws(() => parseChecklist({ set_label: "S", cards: [{ player_names: "x" }] }, "T"), /cards\[0\].*card_no/);
  assert.throws(() => parseChecklist({ set_label: "S", cards: ["x"] }, "T"), /cards\[0\]/);
  assert.throws(() => parseChecklist({ set_label: "S", checklist_date: "yesterday", cards: CARDS }, "T"), /checklist_date/);
  assert.throws(() => parseChecklist({ set_label: "S", cards: new Array(2001).fill(CARDS[0]) }, "T"), /at most 2000/);
});

test("fill_checklist inserts first, then drops only the set's older rows", async () => {
  const { db, calls } = fakeDb(() => ({}));
  const out = (await callTool("fill_checklist", { set_label: "2026 Topps Chrome", cards: CARDS }, db)) as Record<string, unknown>;
  assert.deepEqual([out.cards, out.replaced, out.set_key], [2, true, "2026toppschrome"]);
  assert.deepEqual(calls.map((c) => c.ops[0].method), ["insert", "delete"]);
  const del = calls[1];
  assert.deepEqual(op(del, "eq")?.args, ["set_key", "2026toppschrome"]);
  const startedAt = ((op(calls[0], "insert")?.args[0] as { fetched_at: string }[])[0]).fetched_at;
  assert.deepEqual(op(del, "lt")?.args, ["fetched_at", startedAt]);
});

test("fill_checklist: replace=false never deletes; a failed insert deletes nothing; big sets go in chunks of 500", async () => {
  const a = fakeDb(() => ({}));
  await callTool("fill_checklist", { set_label: "S1", replace: false, cards: new Array(1200).fill(CARDS[0]) }, a.db);
  assert.deepEqual(a.calls.map((c) => c.ops[0].method), ["insert", "insert", "insert"]);
  assert.deepEqual(a.calls.map((c) => (op(c, "insert")?.args[0] as unknown[]).length), [500, 500, 200]);
  const b = fakeDb((c) => (c.ops[0].method === "insert" ? { error: { message: "denied" } } : {}));
  await assert.rejects(callTool("fill_checklist", { set_label: "S1", cards: CARDS }, b.db), /couldn't write the checklist/);
  assert.deepEqual(b.calls.map((c) => c.ops[0].method), ["insert"]);
});

test("scan_card: returns the candidate, saves nothing, and surfaces scan errors as tool errors", async () => {
  const { db, calls } = fakeDb(() => ({}));
  const orig = scanDeps.scan;
  const seen: unknown[] = [];
  scanDeps.scan = (async (input) => {
    seen.push(input);
    return { candidate: { year: 2026, brand: "Topps", player_names: "Caleb Williams", confidence: 0.9 }, provider: "cli", model: "m" };
  }) as typeof scanDeps.scan;
  try {
    const out = (await callTool("scan_card", { image_base64: "AAAA", media_type: "image/jpeg", hint: "chrome" }, db)) as { candidate: { player_names: string }; saved: boolean };
    assert.equal(out.candidate.player_names, "Caleb Williams");
    assert.equal(out.saved, false);
    assert.deepEqual(seen, [{ imageB64: "AAAA", mediaType: "image/jpeg", hint: "chrome" }]);
    assert.equal(calls.length, 0, "no database access");
    await assert.rejects(callTool("scan_card", { media_type: "image/jpeg" }, db), /image_base64 is required/);
    scanDeps.scan = (async () => { throw new ScanError("That photo is over 5 MB. Shrink it and try again.", 413); }) as typeof scanDeps.scan;
    const r = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "scan_card", arguments: { image_base64: "AAAA", media_type: "image/jpeg" } } }, db);
    assert.match(JSON.stringify(r), /isError.*over 5 MB/);
  } finally { scanDeps.scan = orig; }
});

test("scan_card and fill_checklist are listed; scan_card is read-only", () => {
  const names = TOOLS.map((t) => t.name);
  assert.ok(names.includes("fill_checklist") && names.includes("scan_card"));
  assert.equal(TOOLS.find((t) => t.name === "scan_card")?.annotations?.readOnlyHint, true);
});
