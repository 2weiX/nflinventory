import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { browseSearch, buildQueries, catalogSearch, lookupCandidates, rankCandidates, scoreTitle, type Candidate } from "./ebayCatalog.ts";
import { encrypt } from "./ebayAuth.ts";
import { DraftError } from "./ebayDraft.ts";

const card = {
  id: "c1", year: 2026, brand: "Topps", set_name: "Chrome", subset: null, card_number: "101", player_names: "Caleb Williams",
  parallel: "Gold Refractor", serial_to: 50, is_rookie: true, is_auto: false,
};
const SECRET = "s";
const env = { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "sec", EBAY_RUNAME: "ru", EBAY_TOKEN_ENCRYPTION_KEY: SECRET };

test("queries: full identity first, looser second, parallel through the naming table", () => {
  const [full, loose] = buildQueries(card);
  assert.match(full, /2026 Topps Chrome Caleb Williams #101/);
  assert.match(full, /Gold/);
  assert.match(full, /\/50/);
  assert.doesNotMatch(loose, /#101/);
  assert.deepEqual(buildQueries({ ...card, parallel: null, serial_to: null, is_rookie: false }).length, 2);
});

test("score: right card beats wrong number and wrong parallel", () => {
  const good = scoreTitle("2026 Topps Chrome Caleb Williams #101 Gold Refractor /50 RC", card);
  const wrongNo = scoreTitle("2026 Topps Chrome Caleb Williams #202 Gold Refractor /50 RC", card);
  const base = scoreTitle("2026 Topps Chrome Caleb Williams #101 RC", card);
  assert.ok(good.score > wrongNo.score && good.score > base.score);
  assert.ok(good.hits.includes("player") && good.hits.includes("card #") && good.hits.includes("parallel"));
});

test("rank: one entry per epid, the catalog's wins, sorted by score", () => {
  const mk = (epid: string, source: Candidate["source"], score: number): Candidate => ({ epid, title: epid, aspects: [], source, url: null, score, hits: [] });
  const r = rankCandidates([mk("1", "browse", 5), mk("2", "browse", 9), mk("1", "catalog", 4)]);
  assert.deepEqual(r.map((c) => c.epid), ["2", "1"]);
  assert.equal(r.find((c) => c.epid === "1")!.source, "catalog");
});

const ok = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
const ctxFor = (handler: (url: string, init?: RequestInit) => Response | Promise<Response>) =>
  ({ base: "https://api.test", headers: { authorization: "Bearer T" }, f: async (u: string, i?: RequestInit) => handler(u, i), sleep: async () => {} });

test("catalog search: 204 is an empty answer, summaries become candidates with aspects", async () => {
  assert.deepEqual(await catalogSearch(ctxFor(() => new Response(null, { status: 204 })), "q", card), []);
  const r = await catalogSearch(ctxFor(() => ok({ productSummaries: [{ epid: "9", title: "Caleb Williams 2026 Topps Chrome #101", aspects: [{ localizedName: "Set", localizedValues: ["Chrome"] }] }] })), "q", card);
  assert.equal(r[0].epid, "9");
  assert.deepEqual(r[0].aspects, [{ name: "Set", values: ["Chrome"] }]);
});

test("browse search: groups by epid, drops listings without one", async () => {
  const r = await browseSearch(ctxFor(() => ok({ itemSummaries: [
    { epid: "7", title: "2026 Topps Chrome Caleb Williams #101 Gold /50", itemWebUrl: "u1" },
    { epid: "7", title: "Caleb Williams", itemWebUrl: "u2" },
    { title: "no epid listing" },
  ] })), "q", card);
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0].url, "u1");
  assert.equal(r.noEpid, 1);
});

function fakeDb(row: unknown, token = true) {
  const tok = { refresh_token_enc: encrypt("RT", SECRET), refresh_expires_at: null };
  return { from: (t: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: t === "cards" ? row : token ? tok : null, error: null }) }) }) }) } as unknown as SupabaseClient;
}

test("lookup: catalog 204 falls back to Browse, resolves the title, never writes", async () => {
  const urls: string[] = [];
  const f = async (u: string, init?: RequestInit) => {
    urls.push(`${init?.method ?? "GET"} ${u}`);
    if (u.includes("/oauth2/token")) return ok({ access_token: "UT" });
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer UT");
    if (u.includes("product_summary")) return new Response(null, { status: 204 });
    if (u.includes("item_summary")) return ok({ itemSummaries: [{ epid: "55", title: "2026 Topps Chrome Caleb Williams #101 Gold Refractor /50", itemWebUrl: "x" }] });
    if (u.includes("/product/55")) return ok({ title: "Caleb Williams 2026 Topps Chrome Gold Refractor #101", aspects: [{ localizedName: "Parallel/Variety", localizedValues: ["Gold Refractor"] }] });
    throw new Error(`unexpected ${u}`);
  };
  const r = await lookupCandidates("c1", "U", { db: fakeDb(card), env, fetch: f, sleep: async () => {} });
  assert.equal(r.candidates[0].epid, "55");
  assert.equal(r.candidates[0].title, "Caleb Williams 2026 Topps Chrome Gold Refractor #101");
  assert.equal(r.candidates[0].aspects[0].values[0], "Gold Refractor");
  assert.ok(urls.every((u) => u.startsWith("GET") || u.includes("/oauth2/token")));
  assert.ok(r.notes.some((n) => /no product/.test(n)));
});

test("lookup: a Browse candidate whose product/{epid} 404s is flagged unresolved", async () => {
  const f = async (u: string) => {
    if (u.includes("/oauth2/token")) return ok({ access_token: "UT" });
    if (u.includes("product_summary")) return new Response(null, { status: 204 });
    if (u.includes("item_summary")) return ok({ itemSummaries: [{ epid: "55", title: "2026 Topps Chrome Caleb Williams #101 Gold Refractor /50" }] });
    if (u.includes("/product/55")) return new Response(null, { status: 404 });
    throw new Error(`unexpected ${u}`);
  };
  const r = await lookupCandidates("c1", "U", { db: fakeDb(card), env, fetch: f, sleep: async () => {} });
  assert.equal(r.candidates[0].epid, "55");
  assert.ok(r.candidates[0].unresolved);
  assert.equal(r.candidates[0].aspects.length, 0);
});

test("lookup: no stored eBay connection is a plain not_connected", async () => {
  await assert.rejects(lookupCandidates("c1", "U", { db: fakeDb(card, false), env, fetch: async () => ok({}) }), (e: unknown) => e instanceof DraftError && e.code === "not_connected");
});

const lookupWithCatalog = (catalog: () => Response) => {
  const f = async (u: string) => {
    if (u.includes("/oauth2/token")) return ok({ access_token: "UT" });
    if (u.includes("product_summary")) return catalog();
    if (u.includes("item_summary")) return ok({ itemSummaries: [{ epid: "55", title: "2026 Topps Chrome Caleb Williams #101 Gold Refractor /50", itemWebUrl: "x" }] });
    if (u.includes("/product/55")) return ok({ title: "Caleb Williams 2026 Topps Chrome Gold Refractor #101", aspects: [] });
    throw new Error(`unexpected ${u}`);
  };
  return lookupCandidates("c1", "U", { db: fakeDb(card), env, fetch: f, sleep: async () => {} });
};

test("lookup: a 403 from the Catalog API (C021) still yields Browse candidates and names the cause", async () => {
  const r = await lookupWithCatalog(() => ok({ errors: [{ errorId: 1100, domain: "ACCESS", message: "Insufficient permissions to fulfill the request." }] }, 403));
  assert.equal(r.candidates[0].epid, "55");
  assert.equal(r.candidates[0].source, "browse");
  assert.ok(r.notes.some((n) => /Catalog API refused access \(eBay-side\)/.test(n)));
  assert.ok(!r.notes.some((n) => /no product/.test(n)));
});

test("lookup: a 401 from the Catalog API still throws, so the reconnect path is kept", async () => {
  await assert.rejects(lookupWithCatalog(() => ok({ errors: [{ errorId: 1001 }] }, 401)), (e: unknown) => e instanceof DraftError && e.ebayStatus === 401);
});
