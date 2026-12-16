import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callTool, centsToDollars, dollarsToCents, groupCards, parseCardFields, summarize, TOOLS, yearInZone } from "./mcpTools.ts";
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
      for (const m of ["select", "insert", "update", "delete", "eq", "neq", "in", "ilike", "or", "not", "is", "gte", "order", "limit", "range", "single", "maybeSingle"]) {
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

test("tools/list returns the seven contract tools", async () => {
  const { db } = fakeDb(() => ({}));
  const r = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, db);
  const names = ((r as { result: { tools: { name: string }[] } }).result.tools).map((t) => t.name);
  assert.deepEqual(names, ["search_cards", "get_card", "add_card", "update_card", "set_status", "record_sale", "inventory_summary"]);
  assert.equal(TOOLS.length, 7);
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

test("search_cards with no filters sends none: no eq/ilike/or/not/is, default limit 25", async () => {
  const { db, calls } = fakeDb(() => ({ data: [] }));
  await callTool("search_cards", {}, db);
  for (const m of ["eq", "ilike", "or", "not", "is"]) assert.equal(op(calls[0], m), undefined, m);
  assert.deepEqual(op(calls[0], "limit")?.args, [25]);
});

test("search_cards that matches nothing answers an empty page with zero totals, not an error", async () => {
  const { db } = fakeDb(() => ({ data: [], count: 0 }));
  assert.deepEqual(await callTool("search_cards", { query: "Nobody", status: "personal", set: "Nonexistent" }, db), { total_matches: 0, returned: 0, cards: [] });
  // no count from the database: the total falls back to the rows returned
  const noCount = fakeDb(() => ({ data: [{ id: ID, comp_cents: null }] }));
  assert.deepEqual(await callTool("search_cards", {}, noCount.db), { total_matches: 1, returned: 1, cards: [{ id: ID, comp: null }] });
});

test("search_cards: a NULL column becomes a null dollar field and a NULL set/parallel is just null in the row", async () => {
  const { db } = fakeDb(() => ({ data: [{ id: ID, player_names: "A", set_name: null, parallel: null, comp_cents: null, estimate_cents: null, list_price_cents: null }], count: 1 }));
  const out = (await callTool("search_cards", {}, db)) as { cards: Record<string, unknown>[] };
  assert.deepEqual([out.cards[0].set_name, out.cards[0].parallel, out.cards[0].comp, out.cards[0].estimate, out.cards[0].list_price], [null, null, null, null, null]);
});

test("search_cards: has_epid and graded map true/false to not-null / is-null on the right column", async () => {
  const pairs: [Record<string, unknown>, string, unknown[]][] = [
    [{ has_epid: true }, "not", ["ebay_epid", "is", null]],
    [{ has_epid: false }, "is", ["ebay_epid", null]],
    [{ graded: true }, "not", ["grader", "is", null]],
    [{ graded: false }, "is", ["grader", null]],
  ];
  for (const [args, method, expected] of pairs) {
    const { db, calls } = fakeDb(() => ({ data: [] }));
    await callTool("search_cards", args, db);
    assert.deepEqual(op(calls[0], method)?.args, expected, JSON.stringify(args));
  }
  await assert.rejects(callTool("search_cards", { has_epid: "yes" }, fakeDb(() => ({})).db), /has_epid must be true or false/);
});

test("search_cards: the status filter is an exact eq on status for every valid status, and an unknown status is rejected before any query", async () => {
  for (const status of ["in_stock", "sold", "personal"]) {
    const { db, calls } = fakeDb(() => ({ data: [] }));
    await callTool("search_cards", { status }, db);
    assert.deepEqual(op(calls[0], "eq")?.args, ["status", status], status);
    assert.equal(calls[0].ops.filter((o) => o.method === "eq").length, 1, "no other eq filter");
  }
  const { db, calls } = fakeDb(() => ({ data: [] }));
  await assert.rejects(callTool("search_cards", { status: "gone" }, db), /status must be one of/);
  assert.equal(calls.length, 0, "validation fails before the database is touched");
});

test("search_cards: there is no year filter - a year argument adds no eq/gte, and a year typed in the query is matched as text on the text columns", async () => {
  const { db, calls } = fakeDb(() => ({ data: [] }));
  await callTool("search_cards", { year: 2026 }, db);
  for (const m of ["eq", "gte", "or", "ilike"]) assert.equal(op(calls[0], m), undefined, m);
  const q = fakeDb(() => ({ data: [] }));
  await callTool("search_cards", { query: "2026 chrome" }, q.db);
  const groups = q.calls[0].ops.filter((o) => o.method === "or").map((o) => String(o.args[0]));
  assert.equal(groups.length, 2);
  assert.match(groups[0], /set_name\.ilike\.%2026%/);
  assert.ok(!groups[0].includes("year"), "year is not one of the searched columns");
});

test("search_cards: the set filter is a case-insensitive contains (ilike) with filter syntax neutralised", async () => {
  const { db, calls } = fakeDb(() => ({ data: [] }));
  await callTool("search_cards", { set: "  Topps_Chrome%,(x) " }, db);
  assert.deepEqual(op(calls[0], "ilike")?.args, ["set_name", "%Topps Chrome   x%"]);
});

test("search_cards: the player match is case-insensitive (ilike on player_names) whatever the query's case", async () => {
  for (const query of ["mendoza", "MENDOZA", "MeNdOzA"]) {
    const { db, calls } = fakeDb(() => ({ data: [] }));
    await callTool("search_cards", { query }, db);
    const f = String(op(calls[0], "or")?.args[0]);
    assert.match(f, new RegExp(`player_names\\.ilike\\.%${query}%`), query); // ilike is the case-insensitive operator; the word is passed through
    assert.ok(!/\.like\./.test(f), "never the case-sensitive like");
  }
});

test("search_cards: every query word is its own or-group; only the first 8 words count; blank and punctuation-only queries add none", async () => {
  const run = async (query: string) => {
    const { db, calls } = fakeDb(() => ({ data: [] }));
    await callTool("search_cards", { query }, db);
    return calls[0].ops.filter((o) => o.method === "or");
  };
  assert.equal((await run("caleb williams gold")).length, 3);
  assert.equal((await run("a b c d e f g h i j")).length, 8);
  assert.equal((await run("   ")).length, 0);
  // a punctuation-only word becomes an empty pattern, which matches every row: it filters nothing, but it does not crash
  const punct = await run("),()");
  assert.equal(punct.length, 1);
  assert.match(String(punct[0].args[0]), /player_names\.ilike\.%%/);
});

test("search_cards: a database error is a ToolError, not an empty result", async () => {
  const { db } = fakeDb(() => ({ error: { message: "statement timeout" } }));
  await assert.rejects(callTool("search_cards", { query: "x" }, db), /search failed: statement timeout/);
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
    if (c.table === "cards" && op(c, "update")) return { data: [{ id: ID }] };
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

const SUMMARY_CARDS = [
  { status: "in_stock", year: 2026, brand: "Topps", set_name: "Flagship", comp_cents: 1000, estimate_cents: 500, cost_cents: 200 },
  { status: "in_stock", year: 2026, brand: "Topps", set_name: "Flagship", comp_cents: null, estimate_cents: 500, cost_cents: null },
  { status: "sold", year: 2026, brand: "Topps", set_name: "Inception", comp_cents: null, estimate_cents: null, cost_cents: 100 },
];

test("inventory_summary counts, values and year-to-date profit (view not migrated yet: pages the cards)", async () => {
  const year = yearInZone(new Date(), "Europe/Berlin");
  const { db, calls } = fakeDb((c) =>
    c.table === "card_rollup" ? { error: { message: "relation does not exist" } }
    : c.table === "cards" ? { data: SUMMARY_CARDS }
    : { data: [{ sold_at: `${year}-03-01`, price_cents: 4000, fees_cents: 500, shipping_cents: 100, cost_cents: 1000, profit_cents: 2400 }] },
  );
  const out = (await callTool("inventory_summary", {}, db)) as ReturnType<typeof summarize>;
  assert.equal(out.total_cards, 3);
  assert.deepEqual(out.by_status.in_stock, { count: 2, value: 15, cost: 2 });
  assert.deepEqual(Object.keys(out.in_stock_by_set), ["2026 Topps Flagship"]);
  assert.equal(out.profit_year_to_date.profit, 24);
  assert.equal(out.profit_year_to_date.fees_and_shipping, 6);
  // paging by sold_at alone can repeat or skip rows that share a date: card_id breaks the tie
  const profitCall = calls.find((c) => c.table === "card_profit")!;
  assert.deepEqual(profitCall.ops.filter((o) => o.method === "order").map((o) => o.args[0]), ["sold_at", "card_id"]);
});

test("inventory_summary reads one row per set from the card_rollup view, never one row per card", async () => {
  const { db, calls } = fakeDb((c) =>
    c.table === "card_rollup" ? { data: groupCards(SUMMARY_CARDS) } : { data: [] },
  );
  const out = (await callTool("inventory_summary", {}, db)) as ReturnType<typeof summarize>;
  assert.equal(out.total_cards, 3);
  assert.deepEqual(out.by_status.in_stock, { count: 2, value: 15, cost: 2 });
  assert.ok(!calls.some((c) => c.table === "cards"), "the cards table is not paged when the rollup exists");
});

test("inventory_summary: the paged fallback is capped and says the totals are partial", async () => {
  const page = Array.from({ length: 1000 }, () => SUMMARY_CARDS[0]);
  const { db, calls } = fakeDb((c) => (c.table === "card_rollup" ? { error: { message: "nope" } } : c.table === "cards" ? { data: page } : { data: [] }));
  const out = (await callTool("inventory_summary", {}, db)) as ReturnType<typeof summarize> & { truncated?: boolean };
  assert.equal(out.truncated, true);
  assert.equal(out.total_cards, 10_000);
  assert.equal(calls.filter((c) => c.table === "cards").length, 10);
  assert.match(out.note, /partial/);
});

test("inventory_summary on an empty inventory is all zeros, not a crash", async () => {
  const { db } = fakeDb((c) => (c.table === "card_rollup" ? { data: [] } : { data: [] }));
  const out = (await callTool("inventory_summary", {}, db)) as ReturnType<typeof summarize>;
  assert.equal(out.total_cards, 0);
  assert.deepEqual(out.by_status, {});
  assert.deepEqual(out.in_stock_by_set, {});
  assert.deepEqual(out.profit_year_to_date, { year: yearInZone(new Date(), "Europe/Berlin"), sales: 0, revenue: 0, fees_and_shipping: 0, cost: 0, profit: 0 });
});

test("summarize: NULL year/brand/set group as 'Unknown set', NULL money counts as 0, and sales from other years are excluded from year-to-date", () => {
  const groups = groupCards([
    { status: "in_stock", year: null, brand: null, set_name: null, comp_cents: null, estimate_cents: null, cost_cents: null },
    { status: "in_stock", year: null, brand: null, set_name: null, comp_cents: 300, estimate_cents: 900, cost_cents: 100 },
  ]);
  assert.equal(groups.length, 1);
  const out = summarize(groups, [
    { sold_at: "2025-12-31", price_cents: 9999, fees_cents: 0, shipping_cents: 0, cost_cents: 0, profit_cents: 9999 },
    { sold_at: "2026-01-01", price_cents: 1000, fees_cents: 100, shipping_cents: 50, cost_cents: 400, profit_cents: 450 },
  ], 2026);
  assert.deepEqual(out.in_stock_by_set, { "Unknown set": { count: 2, value: 3, cost: 1 } });
  assert.equal(out.profit_year_to_date.sales, 1);
  assert.equal(out.profit_year_to_date.profit, 4.5);
  // a sold-only group never shows under in_stock_by_set
  assert.deepEqual(summarize(groupCards([{ status: "sold", year: 2026, brand: "Topps", set_name: "X", comp_cents: 1, estimate_cents: null, cost_cents: null }]), [], 2026).in_stock_by_set, {});
});

test("summarize: the year splits in_stock_by_set groups and is the year-to-date filter (a card year is not a sale year)", () => {
  const card = (year: number | null) => ({ status: "in_stock", year, brand: "Panini", set_name: "Prizm", comp_cents: 100, estimate_cents: null, cost_cents: 50 });
  const out = summarize(groupCards([card(2025), card(2026), card(2026), card(null)]), [
    { sold_at: "2026-06-01", price_cents: 1000, fees_cents: 0, shipping_cents: 0, cost_cents: 0, profit_cents: 1000 },
    { sold_at: "2025-06-01", price_cents: 500, fees_cents: 0, shipping_cents: 0, cost_cents: 0, profit_cents: 500 },
  ], 2025);
  assert.deepEqual(Object.keys(out.in_stock_by_set).sort(), ["2025 Panini Prizm", "2026 Panini Prizm", "Panini Prizm"]);
  assert.equal(out.in_stock_by_set["2026 Panini Prizm"].count, 2);
  assert.equal(out.profit_year_to_date.year, 2025);
  assert.equal(out.profit_year_to_date.sales, 1);
  assert.equal(out.profit_year_to_date.revenue, 5);
  assert.equal(summarize([], [{ sold_at: "2026-06-01", price_cents: 1, fees_cents: 0, shipping_cents: 0, cost_cents: 0, profit_cents: 1 }], 2027).profit_year_to_date.sales, 0);
});

test("the year boundary is the owner's, not UTC's", () => {
  const nye = new Date("2026-12-31T23:30:00Z"); // already 2027 in Berlin, still 2026 in New York and UTC
  assert.equal(yearInZone(nye, "Europe/Berlin"), 2027);
  assert.equal(yearInZone(nye, "America/New_York"), 2026);
  assert.equal(yearInZone(nye, "Not/AZone"), 2026, "an unknown zone falls back to UTC instead of throwing");
});

test("record_sale: a card that is claimed by someone else between lookup and update loses its sale row and says so", async () => {
  const { db, calls } = fakeDb((c) => {
    if (c.table === "cards" && op(c, "maybeSingle")) return { data: { id: ID, cost_cents: null, status: "in_stock" } };
    if (c.table === "sales" && op(c, "insert")) return { data: { id: "s-loser" } };
    if (c.table === "cards" && op(c, "update")) return { data: [] }; // the other call already flipped it
    return {};
  });
  await assert.rejects(callTool("record_sale", { card_id: ID, channel: "show", price: 10 }, db), /already recorded as sold/);
  const del = calls.find((c) => c.table === "sales" && op(c, "delete"))!;
  assert.deepEqual(op(del, "eq")?.args, ["id", "s-loser"]);
});

test("record_sale twice at once on one card: exactly one sale survives", async () => {
  // a stateful stand-in for the database: the status flip is atomic, like the real UPDATE ... WHERE status <> 'sold'
  let status = "in_stock";
  const sales = new Set<string>();
  let n = 0;
  const { db } = fakeDb((c) => {
    if (c.table === "cards" && op(c, "maybeSingle")) return { data: { id: ID, cost_cents: null, status } };
    if (c.table === "sales" && op(c, "insert")) { const id = `s${++n}`; sales.add(id); return { data: { id } }; }
    if (c.table === "sales" && op(c, "delete")) { sales.delete(String(op(c, "eq")!.args[1])); return {}; }
    if (c.table === "cards" && op(c, "update")) { if (status === "sold") return { data: [] }; status = "sold"; return { data: [{ id: ID }] }; }
    return {};
  });
  const args = { card_id: ID, channel: "ebay", price: 10 };
  const results = await Promise.allSettled([callTool("record_sale", args, db), callTool("record_sale", args, db)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(sales.size, 1);
});

test("update_card: a grade needs a grader, from the patch or from the card (like add_card)", async () => {
  const noGrader = fakeDb((c) => (c.table === "cards" && op(c, "maybeSingle") ? { data: { grader: null } } : {}));
  await assert.rejects(callTool("update_card", { card_id: ID, grade: "9" }, noGrader.db), /grade needs a grader/);
  assert.ok(!noGrader.calls.some((c) => op(c, "update")), "nothing is written");
  const missing = fakeDb(() => ({ data: null }));
  await assert.rejects(callTool("update_card", { card_id: ID, grade: "9" }, missing.db), /No card/);
  // the card already has a grader, or the patch brings one: fine
  const has = fakeDb((c) => (op(c, "update") ? { data: { id: ID, grade: "9" } } : { data: { grader: "PSA" } }));
  await callTool("update_card", { card_id: ID, grade: "9" }, has.db);
  assert.deepEqual(op(has.calls.find((c) => op(c, "update"))!, "update")?.args[0], { grade: "9" });
  const both = fakeDb(() => ({ data: { id: ID } }));
  await callTool("update_card", { card_id: ID, grade: "9", grader: "PSA" }, both.db);
  assert.equal(both.calls.length, 1, "no extra lookup when the patch carries the grader");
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

test("record_sale surfaces a FAILED rollback instead of hiding the orphan sale", async () => {
  const { db } = fakeDb((c) => {
    if (c.table === "cards" && op(c, "maybeSingle")) return { data: { id: ID, cost_cents: null, status: "in_stock" } };
    if (c.table === "sales" && op(c, "insert")) return { data: { id: "s1" } };
    if (c.table === "cards" && op(c, "update")) return { error: { message: "boom" } };
    if (c.table === "sales" && op(c, "delete")) return { error: { message: "rls denied" } };
    return {};
  });
  await assert.rejects(callTool("record_sale", { card_id: ID, channel: "show", price: 10 }, db), /sale could not be removed.*rls denied.*s1/);
});

test("an unexpected tool failure is logged before the generic answer", async () => {
  const logged: unknown[][] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logged.push(a); };
  try {
    const { db } = fakeDb(() => { throw new Error("db exploded"); });
    const r = await handleMessage({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "get_card", arguments: { card_id: ID } } }, db);
    assert.match((r as { result: { content: { text: string }[] } }).result.content[0].text, /Something went wrong running the tool/);
  } finally {
    console.error = orig;
  }
  assert.equal(logged.length, 1);
  assert.match(String(logged[0][0]), /get_card/);
  assert.match(String((logged[0][1] as Error).message), /db exploded/);
});
