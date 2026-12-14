import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildAspects, buildInventoryItem, buildOffer, conditionFor, createDraft, DraftError, ebayFetch, skuFor } from "./ebayDraft.ts";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { decrypt, encrypt, makeState, readState, safeReturnPath } from "./ebayAuth.ts";
import { challengeResponse, eraseEbayData } from "./ebayDeletion.ts";
import { ebayTitle } from "./format.ts";

const card = {
  id: "11111111-2222-3333-4444-555555555555", year: 2026, brand: "Topps", set_name: "Chrome", subset: null, card_number: "101",
  player_names: "Caleb Williams", team: "Bears", jersey_number: "18", parallel: "Gold Refractor", serial_to: 50, serial_number: null,
  is_rookie: true, is_auto: false, auto_type: null, is_patch: false, grader: null, grade: null, grading_candidate: null,
  cost_cents: null, comp_cents: null, estimate_cents: 4500, list_price_cents: null, status: "in_stock" as const, ebay_epid: null,
  ebay_catalog_title: null, ebay_reference_ids: null, price_source_url: null, notes: null,
};

const SECRET = "test-encryption-key";
const env = { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "sec", EBAY_RUNAME: "ru", EBAY_TOKEN_ENCRYPTION_KEY: SECRET, EBAY_ENV: "sandbox" };

test("payload: title, specifics, price, no ePID by default", () => {
  const item = buildInventoryItem(card);
  assert.equal(item.product.title, ebayTitle(card));
  assert.ok(item.product.title.length <= 80);
  assert.ok(!("epid" in item.product));
  const a = buildAspects(card);
  assert.deepEqual(a["Player/Athlete"], ["Caleb Williams"]);
  assert.deepEqual(a["Card Manufacturer"], ["Topps"]);
  assert.deepEqual(a["Parallel/Variety"], ["Gold Refractor"]);
  assert.deepEqual(a["Print Run"], ["50"]);
  assert.deepEqual(a["Graded"], ["No"]);
  assert.deepEqual(a["Features"], ["Rookie"]);
  assert.equal(item.availability.shipToLocationAvailability.quantity, 1);
  const offer = buildOffer(card, "SKU1");
  assert.equal(offer.categoryId, "261328");
  assert.equal(offer.marketplaceId, "EBAY_US");
  assert.equal(offer.format, "FIXED_PRICE");
  assert.equal(offer.pricingSummary.price.value, "45.00");
});

test("payload: list price beats estimate; ePID is sent when the card has one", () => {
  assert.equal(buildOffer({ ...card, list_price_cents: 6000 }, "S").pricingSummary.price.value, "60.00");
  assert.equal(buildInventoryItem({ ...card, ebay_epid: "123" }).product.epid, "123");
});

test("payload: no price is a plain-words error", () => {
  assert.throws(() => buildOffer({ ...card, estimate_cents: null }, "S"), (e: unknown) => e instanceof DraftError && e.code === "no_price");
});

test("condition mapping: graded vs ungraded", () => {
  assert.equal(conditionFor(card).id, "4000");
  const g = conditionFor({ grader: "PSA", grade: "10" });
  assert.equal(g.id, "2750");
  assert.deepEqual(g.descriptors, [{ name: "27501", values: ["275010"] }, { name: "27502", values: ["275020"] }]);
  assert.deepEqual(conditionFor({ grader: "BGS", grade: "9.5" }).descriptors[1], { name: "27502", values: ["275021"] });
  const a = buildAspects({ ...card, grader: "PSA", grade: "9" });
  assert.deepEqual(a["Graded"], ["Yes"]);
  assert.deepEqual(a["Professional Grader"], ["PSA"]);
  assert.deepEqual(a["Grade"], ["9"]);
});

const noGrade = (e: unknown) => e instanceof DraftError && e.code === "no_grade";

test("condition: grader without grade, or grade without grader, is refused in plain words", () => {
  assert.throws(() => conditionFor({ grader: "PSA", grade: null }), (e: unknown) => noGrade(e) && /grader but no grade/.test((e as Error).message));
  assert.throws(() => conditionFor({ grader: null, grade: "9" }), (e: unknown) => noGrade(e) && /grade but no grader/.test((e as Error).message));
  assert.throws(() => conditionFor({ grader: " ", grade: "9" }), noGrade);
  assert.throws(() => buildInventoryItem({ ...card, grader: "PSA", grade: null }), noGrade);
});

test("condition: unknown grader or non-numeric grade is refused, not half-specified", () => {
  assert.throws(() => conditionFor({ grader: "ACME", grade: "9" }), (e: unknown) => noGrade(e) && /ACME/.test((e as Error).message));
  assert.throws(() => conditionFor({ grader: "PSA", grade: "Authentic" }), noGrade);
  assert.throws(() => conditionFor({ grader: "PSA", grade: "9.3" }), noGrade);
  assert.equal(conditionFor({ grader: "psa", grade: "9" }).descriptors.length, 2);
  assert.equal(buildInventoryItem({ ...card, grader: "SGC", grade: "8.5" }).condition, "LIKE_NEW");
});

test("sku is alphanumeric", () => assert.equal(skuFor(card.id), "11111111222233334444555555555555"));

test("retry with backoff on 429 and 5xx, then succeed", async () => {
  const statuses = [429, 503, 200];
  const sleeps: number[] = [];
  const f = async () => new Response(statuses.length > 1 ? "{}" : '{"offerId":"9"}', { status: statuses.shift()! });
  const r = await ebayFetch("https://x", {}, f, async (ms) => void sleeps.push(ms));
  assert.deepEqual(r.body, { offerId: "9" });
  assert.deepEqual(sleeps, [500, 1000]);
});

test("gives up after 2 retries and explains in plain words", async () => {
  let calls = 0;
  const f = async () => (calls++, new Response("{}", { status: 429 }));
  await assert.rejects(ebayFetch("https://x", {}, f, async () => {}), /rate-limiting/);
  assert.equal(calls, 3);
});

test("eBay validation errors are quoted, not retried", async () => {
  let calls = 0;
  const f = async () => (calls++, new Response(JSON.stringify({ errors: [{ longMessage: "Category is invalid." }] }), { status: 400 }));
  await assert.rejects(ebayFetch("https://x", {}, f, async () => {}), /Category is invalid/);
  assert.equal(calls, 1);
});

// --- orchestration with a stub db and mocked eBay ------------------------------------------------

function fakeDb(opts: { card?: unknown; token?: boolean; existing?: unknown }) {
  const inserts: { table: string; row: unknown }[] = [];
  const deletes: string[] = [];
  const db = {
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "limit"]) b[m] = () => b;
      b.insert = (row: unknown) => (inserts.push({ table, row }), b);
      b.delete = () => ((b.deleting = true), b);
      const origEq = b.eq as () => unknown;
      b.eq = (_c: string, v: string) => (b.deleting ? (deletes.push(`${table}:${v}`), Promise.resolve({ error: null })) : origEq());
      const one = () => {
        if (table === "cards") return { data: opts.card ?? null, error: null };
        if (table === "ebay_tokens") return { data: opts.token ? { refresh_token_enc: encrypt("refresh-1", SECRET) } : null, error: null };
        if (table === "listings") return { data: opts.existing ?? { id: "L1" }, error: null };
        return { data: null, error: null };
      };
      b.maybeSingle = async () => one();
      b.single = async () => ({ data: { id: "L1" }, error: null });
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, inserts, deletes };
}

function mockEbay(calls: { url: string; method: string; body?: string }[]) {
  return async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.includes("/inventory_item/")) return new Response(null, { status: 204 });
    if (url.endsWith("/offer")) return new Response('{"offerId":"OFFER-7"}', { status: 201 });
    if (url.includes("/offer/OLD")) return new Response('{"offerId":"OLD"}', { status: 200 });
    return new Response("{}", { status: 404 });
  };
}

test("no eBay token: a clear connect-first state, no eBay call", async () => {
  const { db } = fakeDb({ card, token: false });
  const calls: { url: string; method: string }[] = [];
  await assert.rejects(createDraft(card.id, "u1", { db, env, fetch: mockEbay(calls) }), (e: unknown) => e instanceof DraftError && e.code === "not_connected" && /Connect your eBay account/.test(e.message));
  assert.equal(calls.length, 0);
});

test("missing eBay settings is reported as not configured", async () => {
  const { db } = fakeDb({ card, token: true });
  await assert.rejects(createDraft(card.id, "u1", { db, env: {} }), (e: unknown) => e instanceof DraftError && e.code === "not_configured");
});

test("happy path: inventory item, unpublished offer, listings row; never publishes", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: null });
  const calls: { url: string; method: string; body?: string }[] = [];
  const r = await createDraft(card.id, "u1", { db, env, fetch: mockEbay(calls) });
  assert.equal(r.offerId, "OFFER-7");
  assert.equal(r.already, false);
  assert.ok(calls.some((c) => c.method === "PUT" && c.url.startsWith("https://api.sandbox.ebay.com/sell/inventory/v1/inventory_item/")));
  assert.ok(calls.some((c) => c.method === "POST" && c.url.endsWith("/sell/inventory/v1/offer")));
  assert.ok(!calls.some((c) => /publish/.test(c.url)));
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].table, "listings");
  assert.deepEqual(inserts[0].row, { card_id: card.id, channel: "ebay", external_id: "OFFER-7", status: "draft", title: ebayTitle(card), price_cents: 4500, format: "fixed_price" });
});

test("a card that already has a draft does not create a second one", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: { id: "L0", external_id: "OLD" } });
  const calls: { url: string; method: string }[] = [];
  const r = await createDraft(card.id, "u1", { db, env, fetch: mockEbay(calls) });
  assert.deepEqual([r.offerId, r.already], ["OLD", true]);
  assert.ok(calls.some((c) => c.method === "GET" && c.url.endsWith("/offer/OLD")), "verifies the draft still exists on eBay");
  assert.ok(!calls.some((c) => c.method === "PUT" || c.method === "POST" && !c.url.includes("oauth2")));
  assert.equal(inserts.length, 0);
});

test("a draft deleted in Seller Hub (404) is dropped and a fresh draft is made", async () => {
  const { db, inserts, deletes } = fakeDb({ card, token: true, existing: { id: "L0", external_id: "DEAD" } });
  const calls: { url: string; method: string }[] = [];
  const r = await createDraft(card.id, "u1", { db, env, fetch: mockEbay(calls), sleep: async () => {} });
  assert.deepEqual([r.offerId, r.already], ["OFFER-7", false]);
  assert.deepEqual(deletes, ["listings:L0"]);
  assert.equal(inserts.length, 1);
});

test("a verify hiccup (500) keeps the existing draft row and does not recreate", async () => {
  const { db, inserts, deletes } = fakeDb({ card, token: true, existing: { id: "L0", external_id: "OLD" } });
  const f = async (url: string) => {
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    return new Response("{}", { status: 500 });
  };
  const r = await createDraft(card.id, "u1", { db, env, fetch: f, sleep: async () => {} });
  assert.equal(r.already, true);
  assert.deepEqual([deletes.length, inserts.length], [0, 0]);
});

test("a PUBLISHED offer for the SKU blocks the draft before the inventory item is touched", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: null });
  const calls: { url: string; method: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.includes("/offer?sku=")) return new Response('{"offers":[{"offerId":"LIVE","status":"PUBLISHED"}]}', { status: 200 });
    return new Response("{}", { status: 500 });
  };
  await assert.rejects(createDraft(card.id, "u1", { db, env, fetch: f, sleep: async () => {} }), (e: unknown) => e instanceof DraftError && e.code === "already_published");
  assert.ok(!calls.some((c) => c.method === "PUT"));
  assert.equal(inserts.length, 0);
});

test("ebayFetch gives every call a timeout signal", async () => {
  let signal: AbortSignal | null | undefined;
  await ebayFetch("https://x", { method: "GET" }, async (_u, init) => ((signal = init?.signal), new Response("{}", { status: 200 })));
  assert.ok(signal instanceof AbortSignal);
});

test("the condition mapping matches the live-verified values", () => {
  assert.deepEqual(conditionFor({ grader: null, grade: null }), { id: "4000", enum: "USED_VERY_GOOD", descriptors: [{ name: "40001", values: ["400010"] }] });
  const g = conditionFor({ grader: "PSA", grade: "9" });
  assert.deepEqual([g.id, g.enum], ["2750", "LIKE_NEW"]);
});

// --- crypto / state / deletion challenge ------------------------------------------------------------

test("token encryption round-trips and rejects the wrong key", () => {
  const blob = encrypt("refresh-token", SECRET);
  assert.ok(!blob.includes("refresh-token"));
  assert.equal(decrypt(blob, SECRET), "refresh-token");
  assert.throws(() => decrypt(blob, "other-key"));
});

test("per-purpose keys: a token blob does not open as state, and pre-HKDF token rows still decrypt", () => {
  const blob = encrypt("refresh-token", SECRET);
  assert.throws(() => decrypt(blob, SECRET, "state"));
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", createHash("sha256").update(SECRET).digest(), iv);
  const data = Buffer.concat([c.update("old-token", "utf8"), c.final()]);
  const legacy = [iv, c.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
  assert.equal(decrypt(legacy, SECRET), "old-token");
  assert.throws(() => decrypt(legacy, SECRET, "state"));
  assert.equal(readState(encrypt(JSON.stringify({ at: "j", ret: "/", exp: 9e12 }), SECRET), SECRET, 1), null);
});

test("oauth state: round-trip, expiry, tamper, open-redirect guard", () => {
  const s = makeState("jwt", "/cards/1", SECRET, 1000);
  assert.deepEqual(readState(s, SECRET, 2000)?.ret, "/cards/1");
  assert.equal(readState(s, SECRET, 1000 + 16 * 60_000), null);
  assert.equal(readState(s.replace(/\.([^.])/, (_, c) => `.${c === "A" ? "B" : "A"}`), SECRET, 2000), null);
  assert.equal(safeReturnPath("//evil.com"), "/");
  assert.equal(safeReturnPath("https://evil.com"), "/");
});

test("account-deletion challenge is the hex sha256 of code + token + endpoint", () => {
  assert.equal(challengeResponse("a", "b", "c"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("state carries the nonce", () => {
  assert.equal(readState(makeState("jwt", "/", SECRET, 1000, "n1"), SECRET, 2000)?.nonce, "n1");
});

test("an existing unpublished offer for the SKU is adopted, not duplicated", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: null });
  const calls: { url: string; method: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.includes("/inventory_item/")) return new Response(null, { status: 204 });
    if (url.includes("/offer?sku=")) return new Response('{"offers":[{"offerId":"OFFER-OLD","status":"UNPUBLISHED"}]}', { status: 200 });
    return new Response("{}", { status: 500 });
  };
  const r = await createDraft(card.id, "u1", { db, env, fetch: f, sleep: async () => {} });
  assert.equal(r.offerId, "OFFER-OLD");
  assert.ok(!calls.some((c) => c.method === "POST" && c.url.endsWith("/offer")));
  assert.equal(inserts.length, 1);
});

function eraseDb(failTable?: string, owners: string[] = ["u1"]) {
  const deletes: string[] = [];
  const db = {
    from(table: string) {
      const b: any = {};
      b.select = () => b;
      b.eq = () => (table === "ebay_tokens" && !b.deleting ? Promise.resolve({ data: owners.map((user_id) => ({ user_id })), error: null }) : b);
      b.delete = () => ((b.deleting = true), b);
      b.in = () => (deletes.push(table), Promise.resolve({ error: table === failTable ? { message: "boom" } : null }));
      return b;
    },
  };
  return { db, deletes };
}

test("erase: removes listings and tokens and reports the count", async () => {
  const { db, deletes } = eraseDb();
  assert.deepEqual(await eraseEbayData(db, { userId: "e1", username: null }), { erased: 1, failed: [] });
  assert.deepEqual(deletes, ["listings", "ebay_tokens"]);
});

test("erase: a failed delete is reported, the other still runs", async () => {
  const { db, deletes } = eraseDb("listings");
  const r = await eraseEbayData(db, { userId: "e1", username: null });
  assert.deepEqual(r.failed, ["listings: boom"]);
  assert.equal(r.erased, 0);
  assert.deepEqual(deletes, ["listings", "ebay_tokens"]);
});

test("concurrent createDraft for one card makes one offer and one listings row", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: null });
  const calls: { url: string; method: string }[] = [];
  const base = mockEbay(calls);
  const slow = async (url: string, init?: RequestInit) => (await new Promise((r) => setTimeout(r, 5)), base(url, init));
  const [a, b] = await Promise.all([
    createDraft(card.id, "u1", { db, env, fetch: slow }),
    createDraft(card.id, "u1", { db, env, fetch: slow }),
  ]);
  assert.equal(a.offerId, b.offerId);
  assert.equal(inserts.length, 1);
  assert.equal(calls.filter((c) => c.method === "POST" && c.url.endsWith("/offer")).length, 1);
  // the guard is released afterwards: a later call runs again
  await createDraft(card.id, "u1", { db, env, fetch: slow });
  assert.equal(inserts.length, 2);
});

test("ebayFetch: a hung eBay call is aborted by its timeout signal", async () => {
  const f = (_u: string, init?: RequestInit) =>
    new Promise<Response>((_res, rej) => {
      const fail = () => rej(new DOMException("timed out", "TimeoutError"));
      if (init?.signal?.aborted) fail();
      else init?.signal?.addEventListener("abort", fail);
    });
  const realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => AbortSignal.abort(new DOMException("timed out", "TimeoutError")); // fire at once instead of waiting 20 s
  try {
    await assert.rejects(ebayFetch("https://x", {}, f as never, async () => {}), /timed out/);
  } finally {
    AbortSignal.timeout = realTimeout;
  }
});

test("refresh: a refused grant says reconnect; a transient eBay failure does not", async () => {
  const mk = (status: number, body: string) => async (url: string) =>
    url.includes("/oauth2/token") ? new Response(body, { status }) : new Response("{}", { status: 404 });
  const run = (f: (u: string) => Promise<Response>) => {
    const { db } = fakeDb({ card, token: true, existing: null });
    return createDraft(card.id, "u1", { db, env, fetch: f as never, sleep: async () => {} });
  };
  await assert.rejects(run(mk(400, '{"error":"invalid_grant"}')), (e: unknown) => e instanceof DraftError && e.code === "not_connected" && /expired/.test(e.message));
  await assert.rejects(run(mk(503, "{}")), (e: unknown) => e instanceof DraftError && e.code === "ebay_error" && /temporarily/.test(e.message));
  await assert.rejects(run(async () => { throw new Error("socket hang up"); }), (e: unknown) => e instanceof DraftError && e.code === "ebay_error");
});
