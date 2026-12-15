// The mass-entry route and the eBay comps route, with Supabase (and the football MCP) faked at the network edge.
import { afterEach, beforeEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { authHandler, loadRoute, pgError, post, rest, SB_ENV, stubFetch, useEnv, type Handler } from "./routeHarness.ts";
import { resetCompsGate } from "./compsGate.ts";

type R = Record<string, (req: Request, ctx?: unknown) => Promise<Response> | Response>;
let entry: R, comps: R;
let net: ReturnType<typeof stubFetch> | undefined;
before(async () => {
  useEnv(SB_ENV);
  entry = await loadRoute<R>("app/api/entry/route.ts");
  comps = await loadRoute<R>("app/api/cards/[id]/comps/route.ts");
});
afterEach(() => { net?.restore(); net = undefined; delete process.env.CC_MCP_URL; delete process.env.CC_MCP_TOKEN; });
const withNet = (...h: Handler[]) => (net = stubFetch(...h, authHandler)); // the comps gate reads the bearer via the auth endpoint
const bearer = { authorization: "Bearer good-token" }; // the routeHarness auth fake accepts this one

// ---------------------------------------------------------------------------------------------------
// /api/entry
// ---------------------------------------------------------------------------------------------------

const E = "https://app.test/api/entry";
const cacheRow = (id: string, card_no: string, parallel: string | null, extra: Record<string, unknown> = {}) => ({
  id, set_key: "2026toppsflagship", set_label: "2026 Topps Flagship", card_no, card_key: card_no.replace(/^0+/, ""), player_names: `Player ${card_no}`,
  team: "Bears", subset: null, parallel, serial_to: null, is_rookie: false, is_auto: false, is_patch: false, checklist_date: "2026-11-01", year: 2026, brand: "Topps", ...extra,
});
const CACHE = [cacheRow("c1", "35", null), cacheRow("c2", "35", "Gold", { serial_to: 50 }), cacheRow("c3", "7", null)];
const row = (cardNo: string, hint = "", set = "2026 Topps Flagship") => ({ set, cardNo, hint });
const inserted = () => net!.calls.filter((c) => c.method === "POST" && c.url.includes("/rest/v1/cards")).map((c) => c.body);

test("entry: no bearer token is 401 and nothing is queried", async () => {
  withNet();
  const res = await entry.POST(post(E, { rows: [row("7")] }));
  assert.equal(res.status, 401);
  assert.equal(net!.calls.length, 0);
});

test("entry: bad bodies are 400 - not JSON, no rows, wrong shapes, no card number, more than 500 rows", async () => {
  withNet(rest({ checklist_cache: CACHE }));
  const bad = async (body: unknown, msg?: RegExp) => {
    const res = await entry.POST(post(E, body, bearer));
    assert.equal(res.status, 400, JSON.stringify(body)?.slice(0, 60));
    if (msg) assert.match((await res.json()).error, msg);
  };
  await bad("{nope");
  await bad({});
  await bad({ rows: "x" });
  await bad({ rows: [{ set: "a", cardNo: 5, hint: "" }] });
  await bad({ rows: [row("  ", "", " ")] }, /No rows/);
  await bad({ rows: [row("")].concat([{ set: "2026 Topps Flagship", cardNo: "", hint: "gold" }]) }, /card number/);
  await bad({ rows: Array.from({ length: 501 }, () => row("7")) }, /At most 500/);
  await bad({ choices: [{ row: row("7"), cacheId: 5 }] });
  assert.deepEqual(inserted(), []);
});

test("entry: a checklist match is created as the user (their token is forwarded); review and unverified rows are reported", async () => {
  withNet(rest({ checklist_cache: CACHE, cards: [] }));
  const res = await entry.POST(post(E, { rows: [row("7"), row("035"), row("99")] }, bearer));
  assert.equal(res.status, 200);
  const body = await res.json();
  // 7 -> matched (one version); 035 -> two versions (base + gold) and no hint, so the BASE card wins (a plain card number means the base);
  // 99 -> no such card on the checklist -> unverified free text
  assert.deepEqual(body.summary, { created: 3, matched: 2, review: 0, unverified: 1 });
  assert.equal(body.unverified[0].reason, "no_card");
  const rows = inserted()[0] as Record<string, unknown>[];
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.card_number), ["7", "35", "99"]);
  assert.equal(rows[0].player_names, "Player 7");
  assert.equal(rows[2].unverified, true);
  const cardsWrite = net!.calls.find((c) => c.method === "POST" && c.url.includes("/rest/v1/cards"))!;
  assert.ok(cardsWrite);
  assert.equal(body.checklistDates["2026 Topps Flagship"], "2026-11-01");
});

test("entry: an ambiguous row is sent back for review and NOT created", async () => {
  const two = [cacheRow("a", "35", "Gold"), cacheRow("b", "35", "Red")];
  withNet(rest({ checklist_cache: two, cards: [] }));
  const res = await entry.POST(post(E, { rows: [row("35", "")] }, bearer));
  const body = await res.json();
  assert.equal(body.summary.review, 1);
  assert.equal(body.review[0].candidates.length, 2);
  assert.deepEqual(inserted(), [], "nothing was inserted");
});

test("entry: choices re-read the chosen variant from the cache (the client cannot invent a card), unknown ids are dropped", async () => {
  withNet(rest({ checklist_cache: [CACHE[1]], cards: [] }));
  const res = await entry.POST(post(E, { choices: [
    { row: row("35", "gold"), cacheId: "c2", flags: { is_rookie: true, serial_number: 12, color: "  gold  " } },
    { row: row("35", "gold"), cacheId: "does-not-exist" },
  ] }, bearer));
  const body = await res.json();
  assert.equal(body.created, 1);
  assert.deepEqual(body.ids, ["new-1"]);
  const card = (inserted()[0] as Record<string, unknown>[])[0];
  assert.equal(card.parallel, "Gold");
  assert.equal(card.serial_to, 50);
  assert.equal(card.serial_number, 12);
  assert.equal(card.is_rookie, true);
  assert.equal(card.color, "gold");
  const none = await entry.POST(post(E, { choices: [{ row: row("35", "gold"), cacheId: "gone" }] }, bearer));
  assert.deepEqual(await none.json(), { created: 0, ids: [] });
});

test("entry: a database failure is a 500 with the message, not a crash", async () => {
  withNet(rest({ checklist_cache: CACHE, cards: () => pgError("permission denied for table cards", 403, "42501") }));
  const res = await entry.POST(post(E, { rows: [row("7")] }, bearer));
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /permission denied/);
});

// ---------------------------------------------------------------------------------------------------
// /api/cards/[id]/comps
// ---------------------------------------------------------------------------------------------------

const C = "https://app.test/api/cards/c-1/comps";
const ctx = { params: Promise.resolve({ id: "c-1" }) };
const CARD = { year: 2026, brand: "Topps", set_name: "Chrome", subset: null, player_names: "Caleb Williams", card_number: "101", parallel: null, serial_to: null };
const QUERY = "2026 Topps Chrome Caleb Williams #101";
const fxOk: Handler = (url) => (url.hostname.includes("frankfurter") ? Response.json({ base: "EUR", date: "2026-12-14", rates: { USD: 1.25 } }) : url.hostname.includes("bundesbank") ? new Response("x", { status: 500 }) : undefined);
const mcp = (items: unknown, calls: unknown[] = []): Handler => (url, _i, body) => {
  if (url.hostname !== "mcp.test") return undefined;
  calls.push(body);
  return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { items } } });
};
beforeEach(() => resetCompsGate());

const fresh = () => new Date(Date.now() - 60_000).toISOString();
const stale = () => new Date(Date.now() - 48 * 3_600_000).toISOString();
const cachedRow = (fetched_at: string, query = QUERY) => ({ query, comps: [{ title: "cached", price_cents: 900, url: null }], fetched_at });
const postComps = (path = C, headers: Record<string, string> = bearer) => comps.POST(new Request(path, { method: "POST", headers }), ctx);

test("comps: no bearer token is 401", async () => {
  withNet();
  assert.equal((await postComps(C, {})).status, 401);
  assert.equal(net!.calls.length, 0);
});

test("comps: an unknown card is 404, a database error is 400 with its message", async () => {
  withNet(rest({ cards: [] }));
  assert.equal((await postComps()).status, 404);
  net!.restore();
  withNet(rest({ cards: () => pgError("bad filter", 400) }));
  const res = await postComps();
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /bad filter/);
});

test("comps: a fresh cache row is answered from the cache with NO MCP call", async () => {
  process.env.CC_MCP_URL = "https://mcp.test/mcp";
  const mcpCalls: unknown[] = [];
  withNet(rest({ cards: [CARD], ebay_comps_cache: [cachedRow(fresh())] }), mcp([], mcpCalls));
  const body = await (await postComps()).json();
  assert.equal(body.status, "cached");
  assert.equal(body.comps[0].title, "cached");
  assert.equal(mcpCalls.length, 0);
});

test("comps: stale cache + no MCP configured is 'unavailable' but still returns what is cached", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [cachedRow(stale())] }));
  const res = await postComps();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "unavailable");
  assert.match(body.error, /CC_MCP_URL is not set/);
  assert.equal(body.comps.length, 1);
});

test("comps: a stale cache is refreshed through the MCP, converted to euro, cached and returned", async () => {
  process.env.CC_MCP_URL = "https://mcp.test/mcp";
  process.env.CC_MCP_TOKEN = "mcp-secret";
  const mcpCalls: unknown[] = [];
  withNet(rest({ cards: [CARD], ebay_comps_cache: [cachedRow(stale())] }), fxOk,
    mcp([{ title: "Caleb /RC", price: 125, url: "https://ebay.test/1" }, { title: "free", price: 0 }], mcpCalls));
  const body = await (await postComps()).json();
  assert.equal(body.status, "fetched");
  assert.deepEqual(body.comps, [{ title: "Caleb /RC", price_cents: 10000, url: "https://ebay.test/1" }]); // $125 at 1.25 = EUR 100
  assert.equal(body.query, QUERY);
  assert.deepEqual((mcpCalls[0] as { params: { name: string; arguments: unknown } }).params, { name: "ebay_search", arguments: { query: QUERY, limit: 3 } });
  const write = net!.calls.find((c) => c.method === "POST" && c.url.includes("/rest/v1/ebay_comps_cache"))!;
  assert.equal((write.body as { card_id: string }).card_id, "c-1");
  const mcpRequest = net!.calls.find((c) => c.url === "https://mcp.test/mcp")!;
  assert.ok(mcpRequest);
});

test("comps: a zero-hit MCP answer is NOT cached (claim C016: an empty cache row would read as 'no active listings' for the whole TTL)", async () => {
  process.env.CC_MCP_URL = "https://mcp.test/mcp";
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), fxOk, mcp([]));
  const body = await (await postComps()).json();
  assert.equal(body.status, "fetched");
  assert.deepEqual(body.comps, []);
  assert.ok(!net!.calls.some((c) => c.method === "POST" && c.url.includes("ebay_comps_cache")), "an empty result must not poison the cache");
});

test("comps: ?refresh=1 skips a fresh cache; a changed query invalidates it", async () => {
  process.env.CC_MCP_URL = "https://mcp.test/mcp";
  const mcpCalls: unknown[] = [];
  withNet(rest({ cards: [CARD], ebay_comps_cache: [cachedRow(fresh())] }), fxOk, mcp([{ title: "t", price: 10 }], mcpCalls));
  assert.equal((await (await postComps(`${C}?refresh=1`)).json()).status, "fetched");
  assert.equal(mcpCalls.length, 1);
  net!.restore();
  withNet(rest({ cards: [CARD], ebay_comps_cache: [cachedRow(fresh(), "an older query")] }), fxOk, mcp([{ title: "t", price: 10 }], mcpCalls));
  assert.equal((await (await postComps()).json()).status, "fetched");
  assert.equal(mcpCalls.length, 2);
});

test("comps: a dead MCP, or no euro rate, is 'unavailable' with the reason - never a 500 and never a USD price stored as EUR", async () => {
  process.env.CC_MCP_URL = "https://mcp.test/mcp";
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), (url) => (url.hostname === "mcp.test" ? new Response("down", { status: 503 }) : undefined));
  const down = await (await postComps()).json();
  assert.equal(down.status, "unavailable");
  assert.match(down.error, /MCP answered 503/);
  net!.restore();
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), mcp([{ title: "t", price: 10 }]), (url) => (url.pathname.includes("/auth/v1/") ? undefined : new Response("no", { status: 500 })));
  const noRate = await (await postComps()).json();
  assert.equal(noRate.status, "unavailable");
  assert.match(noRate.error, /euro\/dollar reference rate/);
  assert.ok(!net!.calls.some((c) => c.method === "POST" && c.url.includes("ebay_comps_cache")), "nothing cached without a rate");
});

test("comps: a failing cache write is a 400 with the database's message", async () => {
  process.env.CC_MCP_URL = "https://mcp.test/mcp";
  withNet(rest({ cards: [CARD], ebay_comps_cache: (m) => (m === "POST" ? pgError("rls denied", 403, "42501") : Response.json([])) }), fxOk, mcp([{ title: "t", price: 10 }]));
  const res = await postComps();
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /rls denied/);
});
