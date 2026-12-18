// S27: edit / delete a draft. lib/ebayDraft.ts updateDraft + deleteOwnDraft, the PATCH/DELETE routes, and the row buttons.
import { afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DraftError, deleteOwnDraft, updateDraft } from "./ebayDraft.ts";
import { encrypt } from "./ebayAuth.ts";
import { authHandler, loadRoute, rest, SB_ENV, stubFetch, useEnv } from "./routeHarness.ts";

const SECRET = "test-encryption-key";
const env = { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "sec", EBAY_RUNAME: "ru", EBAY_TOKEN_ENCRYPTION_KEY: SECRET, EBAY_ENV: "sandbox" };
const OFFER = {
  offerId: "OFFER-7", sku: "SKU1", marketplaceId: "EBAY_US", format: "FIXED_PRICE", availableQuantity: 1, categoryId: "261328",
  listingDescription: "<p>x</p>", status: "UNPUBLISHED", listing: { listingStatus: "UNPUBLISHED" },
  pricingSummary: { price: { value: "10.00", currency: "USD" }, minimumAdvertisedPrice: { value: "1.00", currency: "USD" } },
  listingPolicies: { fulfillmentPolicyId: "F", paymentPolicyId: "P", returnPolicyId: "R" },
};
const ROWS = { L1: { id: "L1", user_id: "u1", channel: "ebay", status: "draft", card_id: "C1", external_id: "OFFER-7", price_cents: 1000, title: "Old title" } };

/** A db that applies the eq filters like PostgREST would, so ownership is really exercised. */
function fakeDb(listings: Record<string, Record<string, unknown>> = ROWS, cards: Record<string, unknown>[] = [{ id: "C1", user_id: "u1" }]) {
  const rows: Record<string, Record<string, unknown>> = { ...listings, ...Object.fromEntries(cards.map((c, i) => [`card${i}`, c as Record<string, unknown>])) };
  const updates: { id: unknown; patch: unknown }[] = [];
  const deletes: string[] = [];
  const db = {
    from(table: string) {
      const f: Record<string, unknown> = {};
      let op = "select"; let patch: unknown;
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.update = (p: unknown) => { op = "update"; patch = p; return b; };
      b.delete = () => { op = "delete"; return b; };
      b.limit = () => b;
      b.eq = (c: string, v: unknown) => { f[c] = v; return b; };
      const match = () => Object.values(rows).find((r) => Object.entries(f).every(([k, v]) => r[k] === v));
      b.maybeSingle = async () => {
        if (table === "ebay_tokens") return { data: { refresh_token_enc: encrypt("refresh-1", SECRET) }, error: null };
        return { data: match() ?? null, error: null };
      };
      b.then = (res: (v: unknown) => void) => {
        if (op === "update" && match()) updates.push({ id: f.id, patch });
        if (op === "delete" && match()) deletes.push(f.id as string);
        res({ error: null });
      };
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, updates, deletes };
}

type Call = { url: string; method: string; body?: string };
const ITEM = { sku: "C1", product: { title: "Old title", description: "<p>x</p>", imageUrls: ["https://x/1.jpg"] }, condition: "USED_EXCELLENT", availability: { shipToLocationAvailability: { quantity: 1 } } };
function ebay(calls: Call[], offer: Record<string, unknown> | null = OFFER, rate = 1.1, item: Record<string, unknown> | null = ITEM) {
  return async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body as string | undefined });
    if (url.includes("frankfurter") || url.includes("bundesbank.de")) return new Response(`{"date":"2026-12-18","rates":{"USD":${rate}}}`, { status: 200 });
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.endsWith("/offer/OFFER-7")) {
      if (method === "GET") return offer ? Response.json(offer) : new Response("{}", { status: 404 });
      if (method === "PUT") return new Response(null, { status: 204 });
      if (method === "DELETE") return new Response(null, { status: 204 });
    }
    if (url.endsWith("/inventory_item/C1")) {
      if (method === "GET") return item ? Response.json(item) : new Response("{}", { status: 404 });
      if (method === "PUT") return new Response(null, { status: 204 });
    }
    return new Response("{}", { status: 404 });
  };
}
const ebayCalls = (calls: Call[]) => calls.filter((c) => !c.url.includes("/oauth2/token") && !c.url.includes("frankfurter") && !c.url.includes("bundesbank"));

test("update: GET the offer, PUT the FULL body with the euro price converted to USD, then the local row", async () => {
  const { db, updates } = fakeDb();
  const calls: Call[] = [];
  const r = await updateDraft("L1", "u1", { price_cents: 2000 }, { db, env, fetch: ebay(calls) });
  assert.equal(r.priceUsdCents, 2200); // 20.00 EUR at 1.10
  const seq = ebayCalls(calls).map((c) => c.method);
  assert.deepEqual(seq, ["GET", "PUT"]);
  const put = JSON.parse(ebayCalls(calls)[1].body!);
  assert.deepEqual(put.pricingSummary.price, { value: "22.00", currency: "USD" });
  assert.deepEqual(put.pricingSummary.minimumAdvertisedPrice, OFFER.pricingSummary.minimumAdvertisedPrice); // untouched siblings ride along
  for (const k of ["sku", "marketplaceId", "format", "availableQuantity", "categoryId", "listingDescription", "listingPolicies"]) assert.deepEqual(put[k], (OFFER as Record<string, unknown>)[k], k);
  for (const k of ["offerId", "status", "listing"]) assert.ok(!(k in put), `${k} is read-only`);
  assert.ok(!calls.some((c) => /publish/.test(c.url)));
  assert.deepEqual(updates, [{ id: "L1", patch: { price_cents: 2000 } }]);
});

test("update: a title is GET + PUT on the inventory item (product.title only), then saved locally", async () => {
  const { db, updates } = fakeDb(); const calls: Call[] = [];
  await updateDraft("L1", "u1", { title: "  New title " }, { db, env, fetch: ebay(calls) });
  assert.ok(!calls.some((c) => c.url.includes("frankfurter") || c.url.includes("bundesbank")), "no rate needed without a price");
  const seq = ebayCalls(calls).map((c) => `${c.method} ${c.url.includes("/inventory_item/") ? "item" : "offer"}`);
  assert.deepEqual(seq, ["GET offer", "GET item", "PUT item"]);
  const put = JSON.parse(ebayCalls(calls)[2].body!);
  assert.equal(put.product.title, "New title");
  assert.deepEqual({ ...put, product: { ...put.product, title: "Old title" } }, ITEM); // the rest of the item rides along
  assert.deepEqual(updates[0].patch, { title: "New title" });
});

test("update: a title with no inventory item on eBay is refused and nothing is written anywhere", async () => {
  const { db, updates } = fakeDb(); const calls: Call[] = [];
  await assert.rejects(updateDraft("L1", "u1", { price_cents: 2000, title: "New" }, { db, env, fetch: ebay(calls, OFFER, 1.1, null) }), (e: unknown) => e instanceof DraftError && /title cannot be changed/.test(e.message));
  assert.ok(!ebayCalls(calls).some((c) => c.method !== "GET"));
  assert.equal(updates.length, 0);
});

test("update: the card must be the user's - a listing whose card is not theirs is refused before eBay", async () => {
  const { db, updates } = fakeDb(ROWS, [{ id: "C1", user_id: "someone-else" }]); const calls: Call[] = [];
  await assert.rejects(updateDraft("L1", "u1", { price_cents: 2000 }, { db, env, fetch: ebay(calls) }), (e: unknown) => e instanceof DraftError && e.code === "not_found");
  assert.equal(calls.length, 0);
  assert.equal(updates.length, 0);
});

test("update: a PUBLISHED offer is refused, nothing is PUT and the local row is untouched", async () => {
  for (const status of ["PUBLISHED", undefined]) {
    const { db, updates } = fakeDb();
    const calls: Call[] = [];
    const offer = { ...OFFER, status } as Record<string, unknown>;
    await assert.rejects(updateDraft("L1", "u1", { price_cents: 2000 }, { db, env, fetch: ebay(calls, offer) }), (e: unknown) => e instanceof DraftError && /not a draft|PUBLISHED/.test(e.message) && /nothing was changed/.test(e.message));
    assert.ok(!ebayCalls(calls).some((c) => c.method !== "GET"));
    assert.equal(updates.length, 0);
  }
});

test("update: no rate means no change; an offer gone on eBay and bad input are refused plainly", async () => {
  const { db, updates } = fakeDb();
  const noRate = async (url: string, init?: RequestInit) => (url.includes("frankfurter") || url.includes("bundesbank") ? new Response("nope", { status: 500 }) : ebay([])(url, init));
  await assert.rejects(updateDraft("L1", "u1", { price_cents: 2000 }, { db, env, fetch: noRate }), /reference rate is unavailable/);
  await assert.rejects(updateDraft("L1", "u1", { price_cents: 2000 }, { db, env, fetch: ebay([], null) }), (e: unknown) => e instanceof DraftError && e.code === "not_found");
  for (const bad of [{}, { price_cents: 0 }, { price_cents: 12.5 }, { title: " " }, { title: "x".repeat(81) }]) {
    await assert.rejects(updateDraft("L1", "u1", bad, { db, env, fetch: ebay([]) }), DraftError);
  }
  assert.equal(updates.length, 0);
});

test("ownership: another user's listing is not found and eBay is never called", async () => {
  const { db, updates, deletes } = fakeDb();
  const calls: Call[] = [];
  await assert.rejects(updateDraft("L1", "someone-else", { price_cents: 2000 }, { db, env, fetch: ebay(calls) }), (e: unknown) => e instanceof DraftError && e.code === "not_found");
  await assert.rejects(deleteOwnDraft("L1", "someone-else", { db, env, fetch: ebay(calls) }), (e: unknown) => e instanceof DraftError && e.code === "not_found");
  await assert.rejects(updateDraft("nope", "u1", { price_cents: 2000 }, { db, env, fetch: ebay(calls) }), DraftError);
  assert.equal(calls.length, 0);
  assert.equal(updates.length + deletes.length, 0);
  // a non-draft / non-ebay row of the right owner is not editable either
  const other = fakeDb({ L2: { ...ROWS.L1, id: "L2", status: "sold", channel: "ebay" } });
  await assert.rejects(updateDraft("L2", "u1", { price_cents: 2000 }, { db: other.db, env, fetch: ebay(calls) }), DraftError);
});

test("delete: reuses releaseDraft on the listing's card - eBay offer deleted, then the local row", async () => {
  const { db, deletes } = fakeDb({ L1: ROWS.L1 });
  const calls: Call[] = [];
  const r = await deleteOwnDraft("L1", "u1", { db, env, fetch: ebay(calls) });
  assert.deepEqual(r, { released: true, ebayOfferDeleted: true });
  assert.deepEqual(ebayCalls(calls).map((c) => c.method), ["GET", "DELETE"]);
  assert.deepEqual(deletes, ["L1"]);
});

test("delete: a PUBLISHED offer is refused and nothing is deleted", async () => {
  const { db, deletes } = fakeDb({ L1: ROWS.L1 });
  const calls: Call[] = [];
  await assert.rejects(deleteOwnDraft("L1", "u1", { db, env, fetch: ebay(calls, { ...OFFER, status: "PUBLISHED" }) }), /already live on eBay/);
  assert.ok(!calls.some((c) => c.method === "DELETE"));
  assert.equal(deletes.length, 0);
});

// --- routes -------------------------------------------------------------------------------------------------

type Route = Record<string, (req: Request) => Promise<Response>>;
let route: Route;
let net: ReturnType<typeof stubFetch> | undefined;
before(async () => { useEnv(SB_ENV); route = await loadRoute<Route>("app/api/ebay/drafts/route.ts"); });
afterEach(() => { net?.restore(); net = undefined; });
const req = (method: string, path: string, body?: unknown, token = "good-token") =>
  new Request(`https://app.test/api/ebay/drafts${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

test("routes: PATCH and DELETE need a signed-in user and an id", async () => {
  net = stubFetch(authHandler);
  assert.equal((await route.PATCH(req("PATCH", "", { id: "L1", price_cents: 100 }, "bad-token"))).status, 401);
  assert.equal((await route.DELETE(req("DELETE", "?id=L1", undefined, "bad-token"))).status, 401);
  assert.equal((await route.PATCH(req("PATCH", "", { price_cents: 100 }))).status, 400);
  assert.equal((await route.PATCH(req("PATCH", "", { id: "L1", price_cents: "5" }))).status, 400);
  assert.equal((await route.DELETE(req("DELETE", ""))).status, 400);
  assert.ok(!net.calls.some((c) => c.url.includes("/rest/v1/")));
});

test("routes: another user's listing answers 404 (the query is scoped to the caller)", async () => {
  let q: URL | undefined;
  net = stubFetch(authHandler, rest({ listings: (_m, url) => { q = url; return Response.json([]); } }));
  process.env.EBAY_CLIENT_ID = "id";
  const res = await route.PATCH(req("PATCH", "", { id: "L9", price_cents: 100 }));
  assert.equal(res.status, 404);
  assert.equal(q?.searchParams.get("user_id"), "eq.U1");
  assert.equal(q?.searchParams.get("status"), "eq.draft");
  assert.equal((await route.DELETE(req("DELETE", "?id=L9"))).status, 404);
});
