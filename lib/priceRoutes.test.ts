// The S19 pricing routes (read panel + write), with Supabase and the cc-mcp faked at the network edge.
import { afterEach, beforeEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { authHandler, loadRoute, pgError, post, rest, SB_ENV, stubFetch, useEnv, type Handler } from "./routeHarness.ts";
import { mcpGate, resetCompsGate } from "./compsGate.ts";

type R = Record<string, (req: Request, ctx?: unknown) => Promise<Response> | Response>;
let pricing: R, price: R;
let net: ReturnType<typeof stubFetch> | undefined;
before(async () => {
  useEnv(SB_ENV);
  pricing = await loadRoute<R>("app/api/cards/[id]/pricing/route.ts");
  price = await loadRoute<R>("app/api/cards/[id]/price/route.ts");
});
beforeEach(() => { resetCompsGate(); process.env.CC_MCP_URL = "https://mcp.test/mcp"; });
afterEach(() => { net?.restore(); net = undefined; delete process.env.CC_MCP_URL; });

const ID = "11111111-1111-1111-1111-111111111111";
const ctx = { params: Promise.resolve({ id: ID }) };
const bearer = { authorization: "Bearer good-token" };
const CARD = { year: 2026, brand: "Topps", set_name: "Chrome", subset: null, player_names: "Caleb Williams", card_number: "101", parallel: "Gold Wave", serial_to: 50, comp_cents: null, estimate_cents: null };
const fxOk: Handler = (url) => (url.hostname.includes("frankfurter") ? Response.json({ base: "EUR", date: "2026-12-14", rates: { USD: 1.25 } }) : url.hostname.includes("bundesbank") ? new Response("x", { status: 500 }) : undefined);

const PC_ROWS = [{ card_no: "101", parallel: "Gold Wave Refractor", run: 50, psa10: 250, est_strict: 125, est_relaxed: 300 }];
/** The fake cc-mcp: ebay_search answers by query, pc answers PC_ROWS. */
const cc = (asksByQuery: Record<string, unknown[]>, pcRows: unknown[] = PC_ROWS, calls: { name: string; args: Record<string, unknown> }[] = []): Handler => (url, _i, body) => {
  if (url.hostname !== "mcp.test") return undefined;
  const p = (body as { params: { name: string; arguments: Record<string, unknown> } }).params;
  calls.push({ name: p.name, args: p.arguments });
  const payload = p.name === "pc" ? { rows: pcRows } : { items: asksByQuery[p.arguments.query as string] ?? [] };
  return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: payload } });
};
const EXACT = "2026 Topps Chrome Caleb Williams #101 Gold Wave /50";
const SET = "2026 Topps Chrome Caleb Williams";
const ASKS = [{ title: "a", price: 125, url: "https://ebay.test/1" }, { title: "b", price: 150 }, { title: "c", price: 175 }];
// the atomic price write (migration 0015) is an RPC; `rpcFail` makes it answer a database error
let rpcFail: Response | null = null;
const rpc: Handler = (url) => (url.pathname === "/rest/v1/rpc/set_card_price" ? rpcFail ?? new Response(null, { status: 204 }) : undefined);
const withNet = (...h: Handler[]) => (net = stubFetch(rpc, ...h, authHandler, fxOk));
beforeEach(() => { rpcFail = null; });
const writes = (table: string, method = "PATCH") => net!.calls.filter((c) => c.method === method && c.url.includes(`/rest/v1/${table}`));
/** The set_card_price RPC calls: the only way the route may write a price or its history. */
const setPrice = () => net!.calls.filter((c) => c.url.endsWith("/rest/v1/rpc/set_card_price")).map((c) => c.body);
const noDirectWrites = () => assert.deepEqual([...writes("cards"), ...writes("card_values", "POST")], []);
const call = (route: R, body?: unknown, headers: Record<string, string> = bearer) =>
  route.POST(body === undefined ? new Request("https://app.test/x", { method: "POST", headers }) : post("https://app.test/x", body, headers), ctx);

test("pricing: no sign-in is 401; a panel load never writes the card", async () => {
  withNet();
  assert.equal((await call(pricing, undefined, {})).status, 401);
  net!.restore();
  withNet(rest({ cards: [CARD], ebay_comps_cache: [], card_values: [] }), cc({ [EXACT]: ASKS }));
  const res = await call(pricing);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.sold.note, "no sold price on file");
  assert.equal(j.rate_note, "Rate 1.25, 2026-12-14");
  assert.deepEqual(j.estimates, [{ key: "strict", method: "tier-median", cents: 10000 }, { key: "relaxed", method: "ladder-derivation", cents: 24000 }]);
  assert.deepEqual(j.psa10, { cents: 20000, estimated: false });
  assert.equal(j.asks.tier, "exact");
  assert.deepEqual(j.asks.comps.map((c: { price_cents: number }) => c.price_cents), [10000, 12000, 14000]);
  assert.deepEqual(setPrice(), []);
  assert.deepEqual(writes("card_values", "POST"), []);
});

test("pricing: no cc variant -> no PSA 10 on file, no estimates; eBay down -> the row says why, the rest still loads", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({}, []));
  const j = await (await call(pricing)).json();
  assert.deepEqual(j.estimates, []);
  assert.equal(j.psa10.cents, null);
  assert.equal(j.psa10.note, "no PSA 10 on file");
  assert.equal(j.asks, null);
});

test("pricing: a fresh cache row answers the asks with no eBay search", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const row = { query: EXACT, comps: [{ title: "cached", price_cents: 900, url: null }], fetched_at: new Date(Date.now() - 60_000).toISOString() };
  withNet(rest({ cards: [CARD], ebay_comps_cache: [row] }), cc({}, PC_ROWS, calls));
  const j = await (await call(pricing)).json();
  assert.equal(j.asks.comps[0].title, "cached");
  assert.deepEqual(calls.map((c) => c.name), ["pc"]);
});

test("price: exact-card asks write the median to estimate_cents only (never comp_cents) with history", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [], card_values: [] }), cc({ [EXACT]: ASKS }));
  const j = await (await call(price, { apply: "asks" })).json();
  assert.equal(j.comp_cents, null);
  assert.equal(j.estimate_cents, 12000);
  assert.match(j.note, /^estimate set to 120\.00 EUR from 3 asking prices of the exact card - asks, not a sold comp\. Rate 1\.25/);
  assert.deepEqual(setPrice(), [{ p_card_id: ID, p_comp_cents: null, p_estimate_cents: 12000, p_source: "comps-exact" }]);
  noDirectWrites();
});

test("price: a failed atomic write is reported and leaves no separate update to undo", async () => {
  withNet(rest({ cards: [{ ...CARD, estimate_cents: 500 }], ebay_comps_cache: [], card_values: [] }), cc({ [EXACT]: ASKS }));
  rpcFail = pgError("history down", 500);
  const res = await call(price, { apply: "asks" });
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /The price was not changed: history down/);
  assert.equal(setPrice().length, 1);
  noDirectWrites(); // no card PATCH before, none "rolled back" after: nothing can overwrite a concurrent edit
});

test("price: the card vanishing mid-write is a 404", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [], card_values: [] }), cc({ [EXACT]: ASKS }));
  rpcFail = pgError("set_card_price: card not found", 404, "P0002");
  assert.equal((await call(price, { apply: "asks" })).status, 404);
});

test("price: a set-tier match writes the estimate only, never the comp; list price untouched", async () => {
  withNet(rest({ cards: [{ ...CARD, estimate_cents: 500 }], ebay_comps_cache: [], card_values: [] }), cc({ [SET]: ASKS }));
  const j = await (await call(price)).json(); // no body = asks
  assert.equal(j.comp_cents, null);
  assert.equal(j.estimate_cents, 12000);
  assert.match(j.note, /^estimate set to 120\.00 EUR from the set tier/);
  assert.deepEqual(setPrice(), [{ p_card_id: ID, p_comp_cents: null, p_estimate_cents: 12000, p_source: "comps-set" }]);
});

test("price: eBay returns nothing at all -> the cc estimate fills estimate_cents with source cc-estimate", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [], card_values: [] }), cc({}));
  const j = await (await call(price, { apply: "asks" })).json();
  assert.equal(j.estimate_cents, 10000);
  assert.equal(j.comp_cents, null);
  assert.equal(j.source, "cc-estimate");
  assert.match(j.note, /^estimate set to 100\.00 EUR from the cc tier-median estimate - eBay returned nothing/);
  assert.deepEqual(setPrice(), [{ p_card_id: ID, p_comp_cents: null, p_estimate_cents: 10000, p_source: "cc-estimate" }]);
});

test("price: tapping a cc estimate writes estimate_cents with that method's source; no cc data is a 404, nothing written", async () => {
  withNet(rest({ cards: [CARD], card_values: [] }), cc({}));
  const j = await (await call(price, { apply: "estimate_relaxed" })).json();
  assert.equal(j.estimate_cents, 24000);
  assert.equal(j.source, "cc-estimate-relaxed");
  net!.restore();
  withNet(rest({ cards: [CARD], card_values: [] }), cc({}, []));
  const res = await call(price, { apply: "estimate_strict" });
  assert.equal(res.status, 404);
  assert.deepEqual(setPrice(), []);
});

test("price: bad apply is 400, and no sign-in is 401", async () => {
  withNet(rest({ cards: [CARD] }), cc({}));
  assert.equal((await call(price, { apply: "list_price" })).status, 400);
  assert.equal((await call(price, { apply: "asks" }, {})).status, 401);
  assert.deepEqual(setPrice(), []);
});

const PC_EXACT = [{ card_no: "101", parallel: "Gold Wave Refractor", run: 50, kind: "real", raw: 50, est_strict: 125, est_relaxed: 300 }];
const names = (calls: { name: string }[]) => calls.map((c) => c.name);

test("price auto: an exact price-store variant writes comp + estimate and never asks eBay", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({ [EXACT]: ASKS }, PC_EXACT, calls));
  const j = await (await call(price, { apply: "auto" })).json();
  assert.equal(j.comp_cents, 4000);
  assert.equal(j.estimate_cents, 4000);
  assert.equal(j.source, "pc-exact");
  assert.equal(j.plan.source, "pc-exact");
  assert.match(j.plan.note, /^comp set to 40\.00 EUR from the price store's exact variant/);
  assert.deepEqual(names(calls), ["pc"]);
  assert.deepEqual(setPrice(), [{ p_card_id: ID, p_comp_cents: 4000, p_estimate_cents: 4000, p_source: "pc-exact" }]);
});

test("price auto: no exact variant (or only a guesstimate raw) falls to eBay asks", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({ [EXACT]: ASKS }));
  const j = await (await call(price, { apply: "auto" })).json();
  assert.equal(j.source, "comps-exact");
  assert.equal(j.comp_cents, null);
  assert.equal(j.estimate_cents, 12000);
  net!.restore();
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({ [EXACT]: ASKS }, [{ ...PC_EXACT[0], raw: "50.00*" }]));
  assert.equal((await (await call(price, { apply: "auto" })).json()).source, "comps-exact");
});

test("price auto: a stored (non-real) row never writes the comp, even with a raw price", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({ [EXACT]: ASKS }, [{ ...PC_EXACT[0], kind: "stored" }]));
  const j = await (await call(price, { apply: "auto" })).json();
  assert.equal(j.source, "comps-exact");
  assert.equal(j.comp_cents, null);
});

// the live cc-mcp shape: the pc rows ride in the reply TEXT as a #PCJSON# line, with no structured content
const ccText = (rows: unknown[], calls: { name: string }[] = []): Handler => (url, _i, body) => {
  if (url.hostname !== "mcp.test") return undefined;
  const p = (body as { params: { name: string } }).params;
  calls.push({ name: p.name });
  const text = `Price check\n| table |\n#PCJSON#${JSON.stringify(rows)}`;
  return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });
};
const LIVE_ROW = { card_no: "101", players: "Caleb Williams", set_name: "Chrome", product_name: "Topps Chrome", product_id: 1, parallel: "Gold Wave Refractor", run: 50, kind: "real", raw_usd: 50, as_of: "2026-12-18", g9_usd: null, psa10_usd: 250, est_avg: 300, est_median: 125, scp_url: "https://www.sportscardspro.com/console/football-cards-2026-topps-chrome" };

test("price auto: the pc rows in the reply text (#PCJSON#) yield the exact row -> comp + estimate are written", async () => {
  const calls: { name: string }[] = [];
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), ccText([LIVE_ROW], calls));
  const j = await (await call(price, { apply: "auto" })).json();
  assert.equal(j.source, "pc-exact");
  assert.equal(j.comp_cents, 4000);
  assert.equal(j.estimate_cents, 4000);
  assert.deepEqual(calls.map((c) => c.name), ["pc"]);
  net!.restore();
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), ccText([LIVE_ROW]));
  assert.equal((await (await call(pricing)).json()).scp_url, LIVE_ROW.scp_url);
});

test("price auto: no exact variant and no asks -> the cc strict estimate", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({}));
  const j = await (await call(price, { apply: "auto" })).json();
  assert.equal(j.source, "cc-estimate");
  assert.equal(j.estimate_cents, 10000);
  assert.equal(j.comp_cents, null);
});

test("price auto: nothing anywhere is a 404 with nothing written", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({}, []));
  assert.equal((await call(price, { apply: "auto" })).status, 404);
  assert.deepEqual(setPrice(), []);
});

test("price auto: a busy price-store lookup is a retryable 429 - eBay is not asked, nothing is written", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  for (let i = 0; i < 5; i++) await mcpGate.check("U1", { refresh: false, cachedAt: null }, Date.now());
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({ [EXACT]: ASKS }, PC_ROWS, calls));
  const res = await call(price, { apply: "auto" });
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /busy/);
  assert.deepEqual(calls, []);
  assert.deepEqual(setPrice(), []);
});

test("price auto: an unreachable price store is a retryable 502 - eBay is not asked, nothing is written", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const down: Handler = (url) => (url.hostname === "mcp.test" ? new Response("x", { status: 500 }) : undefined);
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), down, cc({ [EXACT]: ASKS }, PC_ROWS, calls));
  const res = await call(price, { apply: "auto" });
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /cc price lookup is not reachable/);
  assert.deepEqual(calls, []);
  assert.deepEqual(setPrice(), []);
});

test("price pc: writes only the exact variant; no exact variant is a plain-words 404 and eBay is never asked", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({ [EXACT]: ASKS }, PC_EXACT, calls));
  const j = await (await call(price, { apply: "pc" })).json();
  assert.equal(j.comp_cents, 4000);
  assert.deepEqual(names(calls), ["pc"]);
  net!.restore();
  const calls2: { name: string; args: Record<string, unknown> }[] = [];
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({ [EXACT]: ASKS }, PC_ROWS, calls2));
  const res = await call(price, { apply: "pc" });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, "no exact variant in the price store");
  assert.deepEqual(names(calls2), ["pc"]);
  assert.deepEqual(setPrice(), []);
});

test("pricing: the exact price-store variant is exposed as pc_exact, null without a real raw price", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({ [EXACT]: ASKS }, PC_EXACT));
  assert.deepEqual((await (await call(pricing)).json()).pc_exact, { cents: 4000, parallel: "Gold Wave Refractor", card_no: "101" });
  net!.restore();
  withNet(rest({ cards: [CARD], ebay_comps_cache: [] }), cc({ [EXACT]: ASKS }));
  assert.equal((await (await call(pricing)).json()).pc_exact, null);
});
