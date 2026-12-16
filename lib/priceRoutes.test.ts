// The S19 pricing routes (read panel + write), with Supabase and the cc-mcp faked at the network edge.
import { afterEach, beforeEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { authHandler, loadRoute, post, rest, SB_ENV, stubFetch, useEnv, type Handler } from "./routeHarness.ts";
import { resetCompsGate } from "./compsGate.ts";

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
const withNet = (...h: Handler[]) => (net = stubFetch(...h, authHandler, fxOk));
const writes = (table: string, method = "PATCH") => net!.calls.filter((c) => c.method === method && c.url.includes(`/rest/v1/${table}`));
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
  assert.deepEqual(writes("cards"), []);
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

test("price: exact-card asks write the median to comp_cents (and the empty estimate) with history", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [], card_values: [] }), cc({ [EXACT]: ASKS }));
  const j = await (await call(price, { apply: "asks" })).json();
  assert.equal(j.comp_cents, 12000);
  assert.equal(j.estimate_cents, 12000);
  assert.match(j.note, /^comp set to 120\.00 EUR from 3 asking prices of the exact card\. Rate 1\.25/);
  assert.deepEqual(writes("cards")[0].body, { comp_cents: 12000, estimate_cents: 12000 });
  assert.equal(writes("card_values", "POST")[0].body instanceof Array ? (writes("card_values", "POST")[0].body as { source: string }[])[0].source : null, "comps");
});

test("price: a set-tier match writes the estimate only, never the comp; list price untouched", async () => {
  withNet(rest({ cards: [{ ...CARD, estimate_cents: 500 }], ebay_comps_cache: [], card_values: [] }), cc({ [SET]: ASKS }));
  const j = await (await call(price)).json(); // no body = asks
  assert.equal(j.comp_cents, null);
  assert.equal(j.estimate_cents, 12000);
  assert.match(j.note, /^estimate set to 120\.00 EUR from the set tier/);
  assert.deepEqual(writes("cards")[0].body, { estimate_cents: 12000 });
});

test("price: eBay returns nothing at all -> the cc estimate fills estimate_cents with source cc-estimate", async () => {
  withNet(rest({ cards: [CARD], ebay_comps_cache: [], card_values: [] }), cc({}));
  const j = await (await call(price, { apply: "asks" })).json();
  assert.equal(j.estimate_cents, 10000);
  assert.equal(j.comp_cents, null);
  assert.equal(j.source, "cc-estimate");
  assert.match(j.note, /^estimate set to 100\.00 EUR from the cc tier-median estimate - eBay returned nothing/);
  assert.deepEqual(writes("cards")[0].body, { estimate_cents: 10000 });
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
  assert.deepEqual(writes("cards"), []);
});

test("price: bad apply is 400, and no sign-in is 401", async () => {
  withNet(rest({ cards: [CARD] }), cc({}));
  assert.equal((await call(price, { apply: "list_price" })).status, 400);
  assert.equal((await call(price, { apply: "asks" }, {})).status, 401);
  assert.deepEqual(writes("cards"), []);
});
