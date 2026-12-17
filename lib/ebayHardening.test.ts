// S21: eBay surface hardening - duplicate offers, published-listing guard, dead drafts, refresh failures,
// credentials out of the URL, erase alerts, rate limits, the sheet relay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createDraft, createOfferOnce, DraftError, ebayFetch, reconcileDrafts, withDeadline } from "./ebayDraft.ts";
import { authorizeUrl, decrypt, ebayConfig, encrypt, EbayAuthError, refreshAccessToken, refreshExpiry, SCOPES } from "./ebayAuth.ts";
import { consumeOAuthState, createOAuthState, OAUTH_STATE_TTL_MS } from "./ebayOAuthState.ts";
import { recordEraseAlert } from "./ebayDeletion.ts";
import { createLimiter, createSharedLimiter } from "./rateLimit.ts";
import { COMPS_SHARED_LIMIT, COMPS_USER_LIMIT, COMPS_WINDOW_MS, createCompsGate, handleComps, REFRESH_COOLDOWN_MS } from "./compsGate.ts";
import { handleSheetRequest, MAX_SHEET_CSV_BYTES, readCapped } from "./sheetRelay.ts";
import { rateLimited, SCAN_LIMIT, SCAN_WINDOW_MS } from "./scanHandler.ts";

const SECRET = "test-encryption-key";
const env = { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "sec", EBAY_RUNAME: "ru", EBAY_TOKEN_ENCRYPTION_KEY: SECRET, EBAY_ENV: "sandbox" };
const card = {
  id: "11111111-2222-3333-4444-555555555555", year: 2026, brand: "Topps", set_name: "Chrome", subset: null, card_number: "101",
  player_names: "Caleb Williams", team: "Bears", jersey_number: "18", parallel: "Gold Refractor", serial_to: 50, serial_number: null,
  is_rookie: true, is_auto: false, auto_type: null, is_patch: false, grader: null, grade: null, grading_candidate: null,
  cost_cents: null, comp_cents: null, estimate_cents: 4500, list_price_cents: null, status: "in_stock" as const, ebay_epid: null,
  ebay_catalog_title: null, ebay_reference_ids: null, price_source_url: null, notes: null,
};

type Row = Record<string, unknown>;
/** A tiny chainable db: tables of rows, select/eq/not/limit/insert/delete, enough for the draft code. */
function memDb(tables: Record<string, Row[]>) {
  const deleted: string[] = [];
  const db = {
    from(table: string) {
      let rows = tables[table] ?? (tables[table] = []);
      let op: "select" | "delete" | "insert" = "select";
      let ins: Row | null = null;
      const b: any = {
        select: () => b,
        eq: (col: string, val: unknown) => ((rows = rows.filter((r) => r[col] === val)), b),
        not: () => b,
        limit: () => b,
        insert: (row: Row) => ((op = "insert"), (ins = row), b),
        delete: () => ((op = "delete"), b),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        single: async () => {
          if (op === "insert") { const r = { id: "L-new", ...ins! }; tables[table].push(r); return { data: r, error: null }; }
          return { data: rows[0] ?? null, error: null };
        },
        then: (res: (v: unknown) => void) => {
          if (op === "delete") {
            for (const r of rows) { deleted.push(`${table}:${String(r.id)}`); tables[table].splice(tables[table].indexOf(r), 1); }
            return res({ error: null });
          }
          return res({ data: rows, error: null });
        },
      };
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, tables, deleted };
}
const seed = (extra: Record<string, Row[]> = {}) => ({
  cards: [card as Row], ebay_tokens: [{ user_id: "u1", refresh_token_enc: encrypt("refresh-1", SECRET) }], listings: [], ...extra,
});

/** A stateful fake eBay: offers per SKU, scripted POST /offer outcomes, a call log. */
function fakeEbay(opts: { offers?: { offerId: string; status: string }[]; postOutcomes?: ("ok" | "created-but-503" | "503" | "net")[]; getOffer?: Record<string, { status: number; body?: unknown }>; tokenReply?: () => Response } = {}) {
  const offers = [...(opts.offers ?? [])];
  const outcomes = [...(opts.postOutcomes ?? ["ok"])];
  const calls: { method: string; url: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (url.includes("frankfurter") || url.includes("bundesbank.de")) return new Response('{"base":"EUR","date":"2026-12-14","rates":{"USD":1.0}}', { status: 200 });
    if (url.includes("/oauth2/token")) return opts.tokenReply?.() ?? new Response('{"access_token":"at"}', { status: 200 });
    if (url.includes("/inventory_item/")) return new Response(null, { status: 204 });
    if (url.includes("/offer?sku=")) return offers.length ? new Response(JSON.stringify({ offers }), { status: 200 }) : new Response("{}", { status: 404 });
    if (method === "POST" && url.endsWith("/offer")) {
      const o = outcomes.shift() ?? "ok";
      if (o === "net") throw new TypeError("fetch failed");
      if (o === "ok" || o === "created-but-503") offers.push({ offerId: `OFFER-${offers.length + 1}`, status: "UNPUBLISHED" });
      if (o === "ok") return new Response(JSON.stringify({ offerId: offers[offers.length - 1].offerId }), { status: 201 });
      return new Response("{}", { status: 503 });
    }
    const m = url.match(/\/offer\/([^/?]+)$/);
    if (m && method === "GET") { const g = opts.getOffer?.[m[1]]; return g ? new Response(JSON.stringify(g.body ?? {}), { status: g.status }) : new Response("{}", { status: 404 }); }
    return new Response("{}", { status: 500 });
  };
  return { f, calls, offers };
}
const posts = (calls: { method: string; url: string }[]) => calls.filter((c) => c.method === "POST" && c.url.endsWith("/offer")).length;
const noSleep = async () => {};

// --- no duplicate offers on retry ----------------------------------------------------------------------

test("POST /offer answers 503 after creating the offer: the probe adopts it, exactly one POST, one offer", async () => {
  const { db, tables } = memDb(seed());
  const eb = fakeEbay({ postOutcomes: ["created-but-503"] });
  const r = await createDraft(card.id, "u1", { db, env, fetch: eb.f, sleep: noSleep });
  assert.equal(r.offerId, "OFFER-1");
  assert.equal(posts(eb.calls), 1);
  assert.equal(eb.offers.length, 1);
  assert.equal(tables.listings.length, 1);
});

test("POST /offer 503 without creating anything: re-POSTs after the probe finds nothing, still one offer", async () => {
  const { db } = memDb(seed());
  const eb = fakeEbay({ postOutcomes: ["503", "net", "ok"] });
  const r = await createDraft(card.id, "u1", { db, env, fetch: eb.f, sleep: noSleep });
  assert.equal(posts(eb.calls), 3);
  assert.equal(eb.offers.length, 1);
  assert.equal(r.offerId, "OFFER-1");
});

test("POST /offer keeps failing: the error surfaces and no second offer exists", async () => {
  const eb = fakeEbay({ postOutcomes: ["503", "503", "503"] });
  await assert.rejects(createOfferOnce("https://x/v1", {}, "SKU", {}, eb.f, noSleep), (e: unknown) => e instanceof DraftError && e.ebayStatus === 503);
  assert.equal(posts(eb.calls), 3);
  assert.equal(eb.offers.length, 0);
});

test("a 4xx on POST /offer is not retried or probed", async () => {
  let n = 0;
  const f = async () => (n++, new Response(JSON.stringify({ errors: [{ message: "bad category" }] }), { status: 400 }));
  await assert.rejects(createOfferOnce("https://x/v1", {}, "SKU", {}, f, noSleep), /bad category/);
  assert.equal(n, 1);
});

test("ebayFetch with retry5xx off still retries 429 but never a 5xx", async () => {
  let n = 0;
  const f = async () => (n++, new Response("{}", { status: 500 }));
  await assert.rejects(ebayFetch("https://x", { method: "POST" }, f, noSleep, { retry5xx: false }));
  assert.equal(n, 1);
  const statuses = [429, 201];
  const g = async () => new Response('{"offerId":"1"}', { status: statuses.shift()! });
  assert.deepEqual((await ebayFetch("https://x", { method: "POST" }, g, noSleep, { retry5xx: false })).body, { offerId: "1" });
});

// --- PUT never overwrites a published listing ------------------------------------------------------------

test("a SKU with a PUBLISHED offer is refused before the inventory-item PUT", async () => {
  const { db, tables } = memDb(seed());
  const eb = fakeEbay({ offers: [{ offerId: "LIVE-1", status: "PUBLISHED" }] });
  await assert.rejects(createDraft(card.id, "u1", { db, env, fetch: eb.f, sleep: noSleep }), (e: unknown) => e instanceof DraftError && /state PUBLISHED/.test(e.message));
  assert.ok(!eb.calls.some((c) => c.method === "PUT"));
  assert.equal(posts(eb.calls), 0);
  assert.equal(tables.listings.length, 0);
});

test("an offer in any unexpected state also blocks the PUT", async () => {
  const { db } = memDb(seed());
  const eb = fakeEbay({ offers: [{ offerId: "X", status: "WITHDRAWN" }] });
  await assert.rejects(createDraft(card.id, "u1", { db, env, fetch: eb.f, sleep: noSleep }), /WITHDRAWN/);
  assert.ok(!eb.calls.some((c) => c.method === "PUT"));
});

test("the offer probe retries a 5xx with backoff like every other call", async () => {
  const { db } = memDb(seed());
  const eb = fakeEbay();
  let probes = 0;
  const f = async (url: string, init?: RequestInit) => (url.includes("/offer?sku=") && probes++ < 2 ? new Response("{}", { status: 503 }) : eb.f(url, init));
  const sleeps: number[] = [];
  const r = await createDraft(card.id, "u1", { db, env, fetch: f, sleep: async (ms) => void sleeps.push(ms) });
  assert.equal(r.already, false);
  assert.deepEqual(sleeps, [500, 1000]);
});

// --- dead drafts -----------------------------------------------------------------------------------------

test("createDraft: a local draft whose offer 404s on eBay is dropped and a fresh draft is made", async () => {
  const { db, tables, deleted } = memDb(seed({ listings: [{ id: "L0", card_id: card.id, channel: "ebay", status: "draft", external_id: "GONE" }] }));
  const eb = fakeEbay({ getOffer: { GONE: { status: 404 } } });
  const r = await createDraft(card.id, "u1", { db, env, fetch: eb.f, sleep: noSleep });
  assert.deepEqual(deleted, ["listings:L0"]);
  assert.equal(r.already, false);
  assert.equal(tables.listings.length, 1);
  assert.equal(tables.listings[0].external_id, "OFFER-1");
});

test("reconcile: Seller-Hub-deleted drafts disappear, live ones stay, a transient failure drops nothing", async () => {
  const { db, tables } = memDb(seed({ listings: [
    { id: "L1", card_id: "c1", channel: "ebay", status: "draft", external_id: "DEAD" },
    { id: "L2", card_id: "c2", channel: "ebay", status: "draft", external_id: "OK" },
    { id: "L3", card_id: "c3", channel: "ebay", status: "draft", external_id: "PUB" },
    { id: "L4", card_id: "c4", channel: "ebay", status: "draft", external_id: "FLAKY" },
  ] }));
  const eb = fakeEbay({ getOffer: { DEAD: { status: 404 }, OK: { status: 200, body: { status: "UNPUBLISHED" } }, PUB: { status: 200, body: { status: "PUBLISHED" } }, FLAKY: { status: 503 } } });
  const r = await reconcileDrafts("u1", { db, env, fetch: eb.f, sleep: noSleep });
  assert.deepEqual(r, { checked: 3, dropped: ["c1"], live: ["c3"], failed: 1 });
  assert.deepEqual(tables.listings.map((l) => l.id), ["L2", "L3", "L4"]);
});

// --- refresh failures ----------------------------------------------------------------------------------------

const refreshWith = (status: number, body: unknown) => refreshAccessToken(ebayConfig(env)!, "rt", async () => new Response(JSON.stringify(body), { status }));

test("refresh: invalid_grant, transient and other failures are told apart", async () => {
  await assert.rejects(refreshWith(400, { error: "invalid_grant" }), (e: unknown) => e instanceof EbayAuthError && e.kind === "invalid_grant");
  await assert.rejects(refreshWith(503, {}), (e: unknown) => e instanceof EbayAuthError && e.kind === "transient");
  await assert.rejects(refreshWith(401, { error: "invalid_client" }), (e: unknown) => e instanceof EbayAuthError && e.kind === "other");
  await assert.rejects(refreshAccessToken(ebayConfig(env)!, "rt", async () => { throw new TypeError("fetch failed"); }), (e: unknown) => e instanceof EbayAuthError && e.kind === "transient");
});

test("createDraft: a dead grant says reconnect, a blip says retry and does not ask to reconnect", async () => {
  const dead = fakeEbay({ tokenReply: () => new Response('{"error":"invalid_grant"}', { status: 400 }) });
  await assert.rejects(createDraft(card.id, "u1", { db: memDb(seed()).db, env, fetch: dead.f, sleep: noSleep }), (e: unknown) => e instanceof DraftError && e.code === "not_connected");
  const blip = fakeEbay({ tokenReply: () => new Response("{}", { status: 502 }) });
  await assert.rejects(createDraft(card.id, "u1", { db: memDb(seed()).db, env, fetch: blip.f, sleep: noSleep }), (e: unknown) => e instanceof DraftError && e.code === "ebay_error" && !/Connect your eBay account again/.test(e.message) && /temporary/.test(e.message));
});

test("scopes: the grant covers inventory, identity and api_scope, and the consent URL asks for all three", () => {
  const all = ["https://api.ebay.com/oauth/api_scope/sell.inventory", "https://api.ebay.com/oauth/api_scope/commerce.identity.readonly", "https://api.ebay.com/oauth/api_scope"];
  for (const sc of all) assert.ok(SCOPES.includes(sc), sc);
  const asked = new URL(authorizeUrl(ebayConfig(env)!, "st")).searchParams.get("scope")!.split(" ");
  assert.deepEqual([...asked].sort(), [...all].sort());
});

test("refresh: invalid_scope is its own kind and createDraft says reconnect, not 'server setting'", async () => {
  await assert.rejects(refreshWith(400, { error: "invalid_scope" }), (e: unknown) => e instanceof EbayAuthError && e.kind === "invalid_scope");
  const eb = fakeEbay({ tokenReply: () => new Response('{"error":"invalid_scope","error_description":"exceeds the scope granted to the client"}', { status: 400 }) });
  await assert.rejects(
    createDraft(card.id, "u1", { db: memDb(seed()).db, env, fetch: eb.f, sleep: noSleep }),
    (e: unknown) => e instanceof DraftError && e.code === "not_connected" && /renewed once/.test(e.message) && /connect again/.test(e.message) && !/server setting/.test(e.message),
  );
});

test("refresh expiry: ok / soon (30 days) / expired / unknown", () => {
  const now = Date.parse("2026-12-15T00:00:00Z");
  const at = (days: number) => new Date(now + days * 86_400_000).toISOString();
  assert.equal(refreshExpiry(at(200), now), "ok");
  assert.equal(refreshExpiry(at(29), now), "soon");
  assert.equal(refreshExpiry(at(-1), now), "expired");
  assert.equal(refreshExpiry(null, now), "unknown");
});

test("createDraft warns when the grant lapses soon", async () => {
  const soon = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const { db } = memDb(seed({ ebay_tokens: [{ user_id: "u1", refresh_token_enc: encrypt("r", SECRET), refresh_expires_at: soon }] }));
  const r = await createDraft(card.id, "u1", { db, env, fetch: fakeEbay().f, sleep: noSleep });
  assert.equal(r.warnings.length, 2); // the grant lapse + the photo-store HEAD failure (no photos in this fake)
  assert.match(r.warnings.join(" "), /lapses on/);
});

// --- timeouts ------------------------------------------------------------------------------------------------------

test("withDeadline: a call that never answers becomes a plain-words error, and the budget is finite", async () => {
  const hang = withDeadline((_u, init) => new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(init.signal!.reason))), 20, 1000);
  await assert.rejects(hang("https://x"), (e: unknown) => e instanceof DraftError && e.ebayStatus === 0 && /did not answer in time/.test(e.message));
  let t = 0;
  const spent = withDeadline(async () => new Response("{}"), 20, 100, () => (t += 60));
  await spent("https://x");
  await assert.rejects(spent("https://x"), /taking too long/);
});

// --- credentials stay out of eBay's logs ----------------------------------------------------------------------

function stateDb() {
  const rows: Row[] = [];
  const db = {
    from: () => {
      let want: unknown;
      const b: any = {
        insert: async (r: Row) => (rows.push(r), { error: null }),
        delete: () => b,
        lt: async () => ({ error: null }),
        eq: (_c: string, v: unknown) => ((want = v), b),
        select: async () => {
          const hit = rows.filter((r) => r.state_hash === want);
          for (const r of hit) rows.splice(rows.indexOf(r), 1);
          return { data: hit, error: null };
        },
      };
      return b;
    },
  };
  return { db, rows };
}

test("oauth state: the URL eBay sees carries no JWT, no user id and no cookie secret", async () => {
  const { db, rows } = stateDb();
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.sig";
  const flow = await createOAuthState(db, "user-uuid-1", "/ebay", 1000);
  const url = authorizeUrl(ebayConfig(env)!, flow.state);
  assert.ok(!url.includes(jwt) && !url.includes("user-uuid-1") && !url.includes(flow.browserSecret));
  assert.ok(!JSON.stringify(rows).includes(flow.state) && !JSON.stringify(rows).includes(flow.browserSecret)); // only hashes are stored
  assert.equal(rows[0].state_hash, createHash("sha256").update(flow.state).digest("hex"));
});

test("oauth state: single use, expiring, bound to the browser secret", async () => {
  const a = stateDb();
  const f1 = await createOAuthState(a.db, "u1", "/cards/1", 1000);
  assert.deepEqual(await consumeOAuthState(a.db, f1.state, f1.browserSecret, 2000), { userId: "u1", ret: "/cards/1" });
  assert.equal(await consumeOAuthState(a.db, f1.state, f1.browserSecret, 2000), null); // replay

  const b = stateDb();
  const f2 = await createOAuthState(b.db, "u1", "/", 1000);
  assert.equal(await consumeOAuthState(b.db, f2.state, "someone-elses-cookie", 2000), null); // other browser
  assert.equal(await consumeOAuthState(b.db, f2.state, f2.browserSecret, 2000), null); // and the row is burned

  const c = stateDb();
  const f3 = await createOAuthState(c.db, "u1", "/", 1000);
  assert.equal(await consumeOAuthState(c.db, f3.state, f3.browserSecret, 1000 + OAUTH_STATE_TTL_MS + 1), null);
  assert.equal(await consumeOAuthState(c.db, "", undefined), null);
});

test("oauth state: an open-redirect return path is neutralised", async () => {
  const { db } = stateDb();
  const f = await createOAuthState(db, "u1", "//evil.com", 1000);
  assert.equal((await consumeOAuthState(db, f.state, f.browserSecret, 2000))?.ret, "/");
});

test("encryption: per-purpose HKDF keys; tokens stored with the old sha256 key still decrypt", async () => {
  const { createCipheriv, randomBytes } = await import("node:crypto");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", createHash("sha256").update(SECRET).digest(), iv);
  const data = Buffer.concat([c.update("old-refresh", "utf8"), c.final()]);
  const legacy = [iv, c.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
  assert.equal(decrypt(legacy, SECRET), "old-refresh");

  const blob = encrypt("new-refresh", SECRET);
  assert.equal(decrypt(blob, SECRET), "new-refresh");
  assert.throws(() => decrypt(blob, SECRET, "another-purpose")); // a key for one purpose opens nothing else
  assert.notEqual(encrypt("x", SECRET, "p1"), encrypt("x", SECRET, "p1")); // fresh iv
  assert.throws(() => decrypt(encrypt("x", SECRET, "p1"), SECRET, "p2"));
});

// --- erase alert ---------------------------------------------------------------------------------------------------------

test("erase with failures raises an owner-visible alert row; success raises none", async () => {
  const inserts: { table: string; row: Row }[] = [];
  const db = { from: (table: string) => ({ insert: async (row: Row) => (inserts.push({ table, row }), { error: null }) }) };
  assert.equal(await recordEraseAlert(db, { userId: "e1", username: null }, []), true);
  assert.equal(inserts.length, 0);
  assert.equal(await recordEraseAlert(db, { userId: "e1", username: null }, ["listings: boom"]), true);
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].table, "ebay_alerts");
  assert.equal(inserts[0].row.kind, "ebay_erase_failed");
  assert.match(String(inserts[0].row.message), /listings: boom/);
});

test("erase alert: no database, or a failing insert, reports false instead of throwing", async () => {
  assert.equal(await recordEraseAlert(null, null, ["x"]), false);
  const bad = { from: () => ({ insert: async () => ({ error: { message: "down" } }) }) };
  assert.equal(await recordEraseAlert(bad, null, ["x"]), false);
});

// --- rate limits -----------------------------------------------------------------------------------------------------------

test("limiter: blocks past the limit, recovers after the window, and evicts idle keys", () => {
  const l = createLimiter(2, 1000, 1);
  assert.equal(l.limited("a", 0), false);
  assert.equal(l.limited("a", 1), false);
  assert.equal(l.limited("a", 2), true);
  for (let i = 0; i < 50; i++) l.limited(`user-${i}`, 10);
  assert.ok(l.size() > 40);
  l.limited("late", 5000); // everything above is outside the window now
  assert.equal(l.size(), 1);
  assert.equal(l.limited("a", 5001), false);
});

test("scan limiter still allows SCAN_LIMIT a minute per user and then refuses", () => {
  const t = 9_000_000;
  for (let i = 0; i < SCAN_LIMIT; i++) assert.equal(rateLimited("scan-user", t + i), false);
  assert.equal(rateLimited("scan-user", t + SCAN_LIMIT), true);
  assert.equal(rateLimited("scan-user", t + SCAN_WINDOW_MS + SCAN_LIMIT), false);
});

// A fake of the shared store behind mcp_gate_take: one window per key, shared by every gate built on it.
function fakeStore() {
  const hits = new Map<string, number[]>();
  let t = 0;
  const take = async (key: string, limit: number, windowMs: number) => {
    const recent = (hits.get(key) ?? []).filter((h) => t - h < windowMs);
    if (recent.length >= limit) return true;
    hits.set(key, [...recent, t]);
    return false;
  };
  return { take, tick: (ms: number) => { t += ms; } };
}
const sharedGate = (take: ReturnType<typeof fakeStore>["take"]) => createCompsGate({
  user: createSharedLimiter(take, COMPS_USER_LIMIT, COMPS_WINDOW_MS),
  shared: createSharedLimiter(take, COMPS_SHARED_LIMIT, COMPS_WINDOW_MS),
});

test("comps gate: two rapid refreshes from one user cost one MCP call, and the shared cap keeps headroom", async () => {
  const gate = createCompsGate();
  const now = 1_000_000;
  const fetchedJustNow = new Date(now - 5_000).toISOString();
  // the second click comes straight after a fetch: answered from the cache
  assert.equal(await gate.check("u1", { refresh: true, cachedAt: fetchedJustNow }, now), "cooldown");
  assert.equal(await gate.check("u1", { refresh: true, cachedAt: fetchedJustNow }, now + 1), "cooldown");
  const old = new Date(now - REFRESH_COOLDOWN_MS - 1).toISOString();
  assert.equal(await gate.check("u1", { refresh: true, cachedAt: old }, now), "go");
});

test("comps gate: one user cannot burn the shared cap; others still get through", async () => {
  const gate = createCompsGate();
  const now = 5_000_000;
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => gate.check("greedy", { refresh: true, cachedAt: null }, now + i)));
  assert.equal(results.filter((r) => r === "go").length, 5);
  assert.ok(results.includes("user_limited"));
  assert.equal(await gate.check("other", { refresh: true, cachedAt: null }, now + 10), "go");
  // all users together stay under the 12/min shared budget (the MCP allows 20)
  let granted = 5 + 1;
  for (let i = 0; i < 20; i++) if (await gate.check(`u${i}`, { refresh: true, cachedAt: null }, now + 20 + i) === "go") granted++;
  assert.equal(granted, 12);
});

test("shared limiter: instances on one store share a window; an unreachable store falls back to the local count", async () => {
  const store = fakeStore();
  const a = createSharedLimiter(store.take, 2, 60_000);
  const b = createSharedLimiter(store.take, 2, 60_000);
  assert.equal(await a.limited("k", 0), false);
  assert.equal(await b.limited("k", 0), false);
  assert.equal(await a.limited("k", 0), true); // b's hit counted for a
  const down = createSharedLimiter(async () => { throw new Error("db down"); }, 1, 60_000);
  assert.equal(await down.limited("k", 0), false);
  assert.equal(await down.limited("k", 1), true);
  const unset = createSharedLimiter(async () => null, 1, 60_000);
  assert.equal(await unset.limited("k", 0), false);
  assert.equal(await unset.limited("k", 1), true);
});

// --- /api/cards/[id]/comps, through the route's handler ---------------------------------------------------------------------------

function compsHarness(store = fakeStore(), cachedFor: Record<string, { query: string; comps: unknown; fetched_at: string }> = {}) {
  const card = { year: 2026, brand: "Panini", set_name: "Flagship", subset: null, player_names: "A. Player", card_number: "1", parallel: null, serial_to: null };
  const upserts: unknown[] = [];
  let mcpCalls = 0;
  const dbFor = () => ({
    from: (table: string) => ({
      select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => ({ data: table === "cards" ? card : cachedFor[id] ?? null, error: null }) }) }),
      upsert: async (row: { card_id: string }) => { upserts.push(row); cachedFor[row.card_id] = row as never; return { error: null }; },
    }),
  });
  const deps = (gate = sharedGate(store.take)) => ({
    getUser: async (token: string) => (token.startsWith("user-") ? token : null),
    dbFor,
    searchMcp: async () => { mcpCalls++; return [{ title: "t", price_cents: 1000, url: null }]; },
    fxRate: async () => ({ rate: 1.1, date: "2026-12-15", source: "test" }),
    gate,
  });
  const post = (d: ReturnType<typeof deps>, token: string, id: string) =>
    handleComps(new Request(`http://x/api/cards/${id}/comps?refresh=1`, { method: "POST", headers: { authorization: `Bearer ${token}` } }), id, d);
  return { deps, post, calls: () => mcpCalls, upserts };
}

test("comps route: two rapid refreshes make one MCP call, even from two instances, and other users keep their budget", async () => {
  const store = fakeStore();
  const old = new Date(Date.now() - 3_600_000).toISOString();
  const h = compsHarness(store, { c1: { query: "stale", comps: [], fetched_at: old } });
  // two server instances: separate gate objects, one shared store
  const inst1 = h.deps(), inst2 = h.deps();
  const first = await (await h.post(inst1, "user-1", "c1")).json();
  const second = await (await h.post(inst2, "user-1", "c1")).json();
  assert.equal(first.status, "fetched");
  assert.equal(second.status, "cached");
  assert.equal(h.calls(), 1);
  assert.equal((await h.post(inst1, "nobody", "c1")).status, 401);
  // the one fetch spent one user hit and one shared hit: 11 more cards by other users fit under the shared cap of 12
  let fetched = 0;
  for (let i = 0; i < 20; i++) {
    const body = await (await h.post(i % 2 ? inst1 : inst2, `user-o${i}`, `n${i}`)).json();
    if (body.status === "fetched") fetched++;
  }
  assert.equal(fetched, COMPS_SHARED_LIMIT - 1);
  assert.equal(h.calls(), 1 + fetched);
});

test("comps route: a user over their own limit is refused without an MCP call and the cached comps stay", async () => {
  const store = fakeStore();
  const h = compsHarness(store);
  const inst = h.deps();
  const bodies = [];
  for (let i = 0; i < COMPS_USER_LIMIT + 2; i++) bodies.push(await (await h.post(inst, "user-greedy", `g${i}`)).json());
  assert.equal(h.calls(), COMPS_USER_LIMIT);
  assert.equal(bodies.at(-1).status, "unavailable");
  assert.match(bodies.at(-1).error, /too fast/);
  assert.equal((await (await h.post(inst, "user-other", "x1")).json()).status, "fetched");
});

// --- /api/sheet ---------------------------------------------------------------------------------------------------------------

const sheetReq = (url: string, auth = "Bearer tok") =>
  new Request(`https://app.test/api/sheet?url=${encodeURIComponent(url)}`, { headers: auth ? { authorization: auth } : {} });
const goodLink = "https://docs.google.com/spreadsheets/d/abc123/edit#gid=0";
const csvRes = (body: BodyInit | null, headers: Record<string, string> = {}) => new Response(body, { status: 200, headers: { "content-type": "text/csv", ...headers } });
const signedIn = { getUser: async (t: string) => (t === "tok" ? "u1" : null) };

test("sheet relay: no session, or a bad token, is refused before anything is fetched", async () => {
  let fetched = 0;
  const deps = { ...signedIn, fetch: (async () => (fetched++, csvRes("a,b"))) as typeof fetch };
  assert.equal((await handleSheetRequest(sheetReq(goodLink, ""), deps)).status, 401);
  assert.equal((await handleSheetRequest(sheetReq(goodLink, "Bearer nope"), deps)).status, 401);
  assert.equal(fetched, 0);
});

test("sheet relay: signed in, a small sheet comes back as CSV", async () => {
  const res = await handleSheetRequest(sheetReq(goodLink), { ...signedIn, fetch: (async () => csvRes("a,b\n1,2")) as typeof fetch });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "a,b\n1,2");
});

test("sheet relay: other hosts and malformed links stay refused", async () => {
  const deps = { ...signedIn, fetch: (async () => csvRes("x")) as typeof fetch };
  assert.equal((await handleSheetRequest(sheetReq("https://evil.example/spreadsheets/d/abc"), deps)).status, 400);
  assert.equal((await handleSheetRequest(sheetReq("not a link"), deps)).status, 400);
});

test("sheet relay: an export beyond ~5 MB is refused - by declared length and by streamed size", async () => {
  const big = "x".repeat(MAX_SHEET_CSV_BYTES + 1);
  const declared = await handleSheetRequest(sheetReq(goodLink), { ...signedIn, fetch: (async () => csvRes("tiny", { "content-length": String(big.length) })) as typeof fetch });
  assert.equal(declared.status, 413);
  const streamed = await handleSheetRequest(sheetReq(goodLink), { ...signedIn, fetch: (async () => csvRes(big)) as typeof fetch });
  assert.equal(streamed.status, 413);
  assert.equal(await readCapped(csvRes("x".repeat(100)), 100), "x".repeat(100));
  assert.equal(await readCapped(csvRes("x".repeat(101)), 100), null);
});

test("sheet relay: a private sheet or a non-CSV answer is the friendly 422", async () => {
  const html = (async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
  assert.equal((await handleSheetRequest(sheetReq(goodLink), { ...signedIn, fetch: html })).status, 422);
});

test("the price route and the comps route draw on the same MCP gate", async () => {
  const { mcpGate, COMPS_USER_LIMIT } = await import("./compsGate.ts");
  const now = Date.now();
  for (let i = 0; i < COMPS_USER_LIMIT; i++) assert.equal(await mcpGate.check("shared-gate-user", { refresh: false, cachedAt: null }, now), "go");
  assert.equal(await mcpGate.check("shared-gate-user", { refresh: false, cachedAt: null }, now), "user_limited");
});
