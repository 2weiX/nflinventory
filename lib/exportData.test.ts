// S6: export and backup. CSV quoting, the backup shape, and that only the signed-in user's rows are asked for.
import { afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { csvField, rowsToCsv } from "./exportData.ts";
import { authHandler, loadRoute, rest, SB_ENV, stubFetch, useEnv, type Handler } from "./routeHarness.ts";

type R = Record<string, (req: Request) => Promise<Response> | Response>;
let cards: R, sales: R, backup: R;
let net: ReturnType<typeof stubFetch> | undefined;
before(async () => {
  useEnv(SB_ENV);
  cards = await loadRoute<R>("app/api/export/cards/route.ts");
  sales = await loadRoute<R>("app/api/export/sales/route.ts");
  backup = await loadRoute<R>("app/api/export/backup/route.ts");
});
afterEach(() => { net?.restore(); net = undefined; });

const AUTH = { authorization: "Bearer good-token" };
const get = (path: string, headers: Record<string, string> = AUTH) => new Request(`https://app.test${path}`, { headers });
/** Like the real database: RLS hides other users' rows, and the route's own user_id filter is applied too. */
const table = (rows: { id: string; user_id: string }[]) => (_m: string, url: URL) => {
  const f = url.searchParams.get("user_id");
  const mine = f ? rows.filter((r) => `eq.${r.user_id}` === f) : rows.filter((r) => r.user_id === "U1");
  return Response.json(mine);
};
const DB = {
  cards: table([{ id: "c1", user_id: "U1" }, { id: "c2", user_id: "U2" }]),
  sales: table([{ id: "s1", user_id: "U1" }, { id: "s2", user_id: "U2" }]),
  listings: table([{ id: "l1", user_id: "U1" }, { id: "l2", user_id: "U2" }]),
  card_values: table([{ id: "v1", user_id: "U1" }, { id: "v2", user_id: "U2" }]),
};
const withNet = (...h: Handler[]) => (net = stubFetch(...h, authHandler));

test("csvField: commas, quotes and newlines are quoted, quotes doubled, null is empty", () => {
  assert.equal(csvField("plain"), "plain");
  assert.equal(csvField("Smith, John"), '"Smith, John"');
  assert.equal(csvField('5" x 7"'), '"5"" x 7"""');
  assert.equal(csvField("a\nb"), '"a\nb"');
  assert.equal(csvField("a\r\nb"), '"a\r\nb"');
  assert.equal(csvField(null), "");
  assert.equal(csvField(undefined), "");
  assert.equal(csvField(0), "0");
  assert.equal(csvField(false), "false");
  assert.equal(csvField({ a: 1, b: "x,y" }), '"{""a"":1,""b"":""x,y""}"');
});

test("rowsToCsv: header from all keys, CRLF rows, no BOM, an empty table is an empty file", () => {
  const csv = rowsToCsv([{ id: "1", notes: 'He said "hi", twice\nthen left', price_cents: 500 }, { id: "2", extra: "x" }]);
  assert.equal(csv, 'id,notes,price_cents,extra\r\n1,"He said ""hi"", twice\nthen left",500,\r\n2,,,x\r\n');
  assert.notEqual(csv.charCodeAt(0), 0xfeff);
  assert.equal(rowsToCsv([]), "");
});

test("export routes: no token or a bad token is 401 and no data is fetched", async () => {
  withNet(rest(DB));
  for (const r of [cards, sales, backup]) {
    assert.equal((await r.GET(get("/api/export/x", {}))).status, 401);
    assert.equal((await r.GET(get("/api/export/x", { authorization: "Bearer bad" }))).status, 401);
  }
  assert.equal(net!.calls.filter((c) => c.url.includes("/rest/v1/")).length, 0);
});

test("cards CSV: an attachment with only the signed-in user's rows, filtered by user_id", async () => {
  withNet(rest(DB));
  const res = await cards.GET(get("/api/export/cards"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /^text\/csv; charset=utf-8/);
  assert.match(res.headers.get("content-disposition")!, /^attachment; filename="nflinventory-cards-\d{4}-\d{2}-\d{2}\.csv"$/);
  const csv = await res.text();
  assert.match(csv, /c1/);
  assert.doesNotMatch(csv, /c2|U2/);
  for (const c of net!.calls.filter((c) => c.url.includes("/rest/v1/cards"))) assert.match(c.url, /user_id=eq\.U1/);
});

test("sales route: sales by default, listings with ?table=listings, never another user's", async () => {
  withNet(rest(DB));
  let csv = await (await sales.GET(get("/api/export/sales"))).text();
  assert.match(csv, /s1/);
  assert.doesNotMatch(csv, /s2|U2/);
  const res = await sales.GET(get("/api/export/sales?table=listings"));
  assert.match(res.headers.get("content-disposition")!, /nflinventory-listings-/);
  csv = await res.text();
  assert.match(csv, /l1/);
  assert.doesNotMatch(csv, /l2|U2/);
});

test("backup: versioned JSON with cards, sales, listings and value_history, only the user's rows", async () => {
  withNet(rest(DB));
  const res = await backup.GET(get("/api/export/backup"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /^application\/json/);
  assert.match(res.headers.get("content-disposition")!, /^attachment; filename="nflinventory-backup-.*\.json"$/);
  const b = await res.json();
  assert.deepEqual(Object.keys(b).sort(), ["cards", "exported_at", "listings", "sales", "value_history", "version"]);
  assert.equal(b.version, 1);
  assert.ok(!Number.isNaN(Date.parse(b.exported_at)));
  assert.deepEqual(b.cards.map((r: { id: string }) => r.id), ["c1"]);
  assert.deepEqual(b.sales.map((r: { id: string }) => r.id), ["s1"]);
  assert.deepEqual(b.listings.map((r: { id: string }) => r.id), ["l1"]);
  assert.deepEqual(b.value_history.map((r: { id: string }) => r.id), ["v1"]);
  assert.ok(net!.calls.filter((c) => c.url.includes("/rest/v1/")).every((c) => c.method === "GET"), "read-only");
});

test("export pages past the 1000-row cap", async () => {
  const all = Array.from({ length: 1500 }, (_, i) => ({ id: String(i).padStart(5, "0"), user_id: "U1" }));
  withNet(rest({ cards: (_m, url) => {
    const [from, to] = [Number(url.searchParams.get("offset") ?? 0), Number(url.searchParams.get("limit") ?? 1000)];
    return Response.json(all.slice(from, from + to));
  } }));
  const csv = await (await cards.GET(get("/api/export/cards"))).text();
  assert.equal(csv.trim().split("\r\n").length, 1501);
});

test("a database error is a 500 with the reason, not a half file", async () => {
  withNet(rest({ cards: () => Response.json({ message: "boom" }, { status: 500 }) }));
  const res = await cards.GET(get("/api/export/cards"));
  assert.equal(res.status, 500);
  assert.match((await res.json()).message, /boom/);
});
