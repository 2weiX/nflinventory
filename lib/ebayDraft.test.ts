import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseDraftSpec, buildAspects, buildInventoryItem, buildOffer, conditionFor, createDraft, DraftError, DraftSpecError, ebayFetch, releaseDraft, skuFor, withDeadline } from "./ebayDraft.ts";
import { decrypt, encrypt, safeReturnPath } from "./ebayAuth.ts";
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
  assert.equal(offer.pricingSummary.price!.value, "45.00");
});

test("payload: list price beats estimate; ePID is sent when the card has one", () => {
  assert.equal(buildOffer({ ...card, list_price_cents: 6000 }, "S").pricingSummary.price!.value, "60.00");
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
  const deletes: { table: string; id?: string }[] = [];
  const db = {
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "limit"]) b[m] = () => b;
      b.insert = (row: unknown) => (inserts.push({ table, row }), b);
      b.delete = () => b;
      const one = () => {
        if (table === "cards") return { data: opts.card ?? null, error: null };
        if (table === "ebay_tokens") return { data: opts.token ? { refresh_token_enc: encrypt("refresh-1", SECRET) } : null, error: null };
        if (table === "listings") return { data: opts.existing ?? { id: "L1" }, error: null };
        return { data: null, error: null };
      };
      b.maybeSingle = async () => one();
      b.single = async () => ({ data: { id: "L1" }, error: null });
      // the delete().eq("id", ...) chain resolves as a thenable, like the real client
      b.then = (res: (v: unknown) => void) => {
        if (table === "listings" && typeof b.id === "string") deletes.push({ table, id: b.id });
        res({ error: null });
      };
      b.eq = (col: string, val: unknown) => { if (col === "id" && typeof val === "string") b.id = val; return b; };
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, inserts, deletes };
}

function mockEbay(calls: { url: string; method: string; body?: string; headers?: Record<string, string> }[]) {
  return async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined, headers: init?.headers as Record<string, string> | undefined });
    if (url.includes("bundesbank.de") || url.includes("frankfurter")) {
      // the FX source answers rate 1.0 so the euro cents ride through unchanged
      return new Response('{"base":"EUR","date":"2026-12-14","rates":{"USD":1.0}}', { status: 200 });
    }
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.includes("/inventory_item/")) return new Response(null, { status: 204 });
    if (url.endsWith("/offer")) return new Response('{"offerId":"OFFER-7"}', { status: 201 });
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

test("C022: the inventory-item PUT and the createOffer POST carry content-language AND accept-language (eBay 25709)", async () => {
  const { db } = fakeDb({ card, token: true, existing: null });
  const calls: { url: string; method: string; headers?: Record<string, string> }[] = [];
  await createDraft(card.id, "u1", { db, env, fetch: mockEbay(calls) });
  const put = calls.find((c) => c.method === "PUT" && c.url.includes("/inventory_item/"));
  const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/sell/inventory/v1/offer"));
  for (const c of [put, post]) {
    assert.ok(c);
    assert.equal(c.headers?.["content-language"], "en-US");
    assert.equal(c.headers?.["accept-language"], "en-US");
  }
});

test("title limit: a card whose title is over 80 characters is sent truncated, not rejected; a short one is sent whole", async () => {
  const long = { ...card, player_names: "Fernando Mendoza-Hernandez de la Santisima Trinidad Gonzalez Villanueva Montgomery", subset: null, parallel: null, team: null };
  const run = async (c: Omit<typeof card, "team" | "parallel" | "subset"> & { team: string | null; parallel: string | null; subset: string | null }) => {
    const { db, inserts } = fakeDb({ card: c, token: true, existing: null });
    const calls: { url: string; method: string; body?: string }[] = [];
    await createDraft(c.id, "u1", { db, env, fetch: mockEbay(calls) });
    const put = calls.find((x) => x.method === "PUT" && x.url.includes("/inventory_item/"))!;
    return { sent: JSON.parse(put.body!).product.title as string, row: inserts[0].row as { title: string } };
  };
  const over = await run(long);
  assert.ok(`2026 Topps Chrome ${long.player_names}`.length > 80, "the fixture really is over-long");
  assert.equal(over.sent.length, 80);
  assert.ok(over.sent.startsWith("2026 Topps Chrome Fernando Mendoza-Hernandez"), "the player is kept, not dropped");
  assert.equal(over.row.title, over.sent);
  const short = await run(card);
  assert.equal(short.sent, "2026 Topps Chrome Caleb Williams #101 Gold Refractor /50 RC Bears");
});

test("a card that already has a live draft does not create a second one", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: { id: "L0", external_id: "OLD" } });
  const calls: { url: string; method: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.endsWith("/offer/OLD")) return new Response('{"offerId":"OLD","status":"UNPUBLISHED"}', { status: 200 });
    return new Response("{}", { status: 500 });
  };
  const r = await createDraft(card.id, "u1", { db, env, fetch: f });
  assert.deepEqual([r.offerId, r.already], ["OLD", true]);
  assert.ok(!calls.some((c) => !c.url.includes("/oauth2/token") && (c.method === "POST" || c.method === "PUT")));
  assert.equal(inserts.length, 0);
});

test("re-pressing Create eBay draft on an existing UNPUBLISHED draft attaches the stored photos", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: { id: "L0", external_id: "OLD" } });
  const calls: { url: string; method: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.includes("/photos/")) return new Response(null, { status: 200 }); // the photo store answers
    if (url.endsWith("/offer/OLD")) return new Response('{"offerId":"OLD","status":"UNPUBLISHED"}', { status: 200 });
    return new Response("{}", { status: 200 });
  };
  const r = await createDraft(card.id, "u1", { db, env, fetch: f });
  assert.equal(r.already, true);
  assert.ok(r.warnings.some((w) => w.includes("Photos attached")), "the warning says so");
  assert.ok(calls.some((c) => c.method === "PUT" && c.url.includes("/inventory_item/")), "the inventory item was re-put with the photos");
  assert.equal(inserts.length, 0, "no second listing row");
});

// --- releaseDraft -----------------------------------------------------------------------------------

test("release: an offer still live (unpublished) is deleted on eBay, then the local row", async () => {
  const { db, deletes } = fakeDb({ token: true, existing: { id: "L9", external_id: "OFFER-7" } });
  const calls: { url: string; method: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.endsWith("/offer/OFFER-7") && (init?.method ?? "GET") === "GET") return new Response('{"offerId":"OFFER-7","status":"UNPUBLISHED"}', { status: 200 });
    if (url.endsWith("/offer/OFFER-7") && init?.method === "DELETE") return new Response(null, { status: 204 });
    return new Response("{}", { status: 404 });
  };
  const r = await releaseDraft(card.id, "u1", { db, env, fetch: f });
  assert.deepEqual(r, { released: true, ebayOfferDeleted: true });
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/offer/OFFER-7")));
  assert.deepEqual(deletes, [{ table: "listings", id: "L9" }]);
});

test("release: an offer already gone on eBay (Seller-Hub-deleted draft) cleans up locally only", async () => {
  const { db, deletes } = fakeDb({ token: true, existing: { id: "L9", external_id: "OFFER-7" } });
  const calls: { url: string; method: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    return new Response("{}", { status: 404 }); // the GET offer 404s
  };
  const r = await releaseDraft(card.id, "u1", { db, env, fetch: f });
  assert.deepEqual(r, { released: true, ebayOfferDeleted: true });
  assert.ok(!calls.some((c) => c.method === "DELETE")); // nothing to delete on eBay
  assert.deepEqual(deletes, [{ table: "listings", id: "L9" }]);
});

test("release: a PUBLISHED offer is refused and nothing is deleted anywhere", async () => {
  const { db, deletes } = fakeDb({ token: true, existing: { id: "L9", external_id: "OFFER-7" } });
  const f = async (url: string, init?: RequestInit) => {
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    return new Response('{"offerId":"OFFER-7","status":"PUBLISHED"}', { status: 200 });
  };
  await assert.rejects(releaseDraft(card.id, "u1", { db, env, fetch: f }), (e: unknown) => e instanceof DraftError && /already live on eBay/.test(e.message));
  assert.equal(deletes.length, 0);
});

test("release: no draft row or no eBay connection is refused without deleting anything", async () => {
  const none = fakeDb({ token: true, existing: false }); // false = no listings row (null falls back to a row in the fake)
  await assert.rejects(releaseDraft(card.id, "u1", { db: none.db, env, fetch: mockEbay([]) }), (e: unknown) => e instanceof DraftError && e.code === "not_found");
  const noTok = fakeDb({ token: false, existing: { id: "L9", external_id: "OFF" } });
  await assert.rejects(releaseDraft(card.id, "u1", { db: noTok.db, env, fetch: mockEbay([]) }), (e: unknown) => e instanceof DraftError && e.code === "not_connected");
  assert.equal(none.deletes.length + noTok.deletes.length, 0);
});

test("the euro price converts to USD for the EBAY_US offer at the daily rate", async () => {
  const { db } = fakeDb({ card, token: true, existing: null });
  const calls: { url: string; method: string; body?: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
    if (url.includes("frankfurter") || url.includes("bundesbank.de")) return new Response('{"base":"EUR","date":"2026-12-14","rates":{"USD":1.084}}', { status: 200 });
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.includes("/inventory_item/")) return new Response(null, { status: 204 });
    if (url.endsWith("/offer")) return new Response('{"offerId":"OFFER-7"}', { status: 201 });
    return new Response("{}", { status: 404 });
  };
  const r = await createDraft(card.id, "u1", { db, env, fetch: f });
  assert.equal(r.offerId, "OFFER-7");
  // euro 45.00 -> USD 48.78 at 1.084, half-up
  const offerBody = JSON.parse(calls.find((c) => c.method === "POST" && c.url.endsWith("/offer"))!.body!);
  assert.deepEqual(offerBody.pricingSummary.price, { value: "48.78", currency: "USD" });
});

test("no rate from any source: the draft refuses instead of guessing", async () => {
  const { db } = fakeDb({ card, token: true, existing: null });
  const f = async (url: string) => new Response("{}", { status: 503 });
  await assert.rejects(createDraft(card.id, "u1", { db, env, fetch: f }), (e: unknown) => e instanceof DraftError && /reference rate is unavailable/.test(e.message));
});

// --- crypto / state / deletion challenge ------------------------------------------------------------

test("token encryption round-trips and rejects the wrong key", () => {
  const blob = encrypt("refresh-token", SECRET);
  assert.ok(!blob.includes("refresh-token"));
  assert.equal(decrypt(blob, SECRET), "refresh-token");
  assert.throws(() => decrypt(blob, "other-key"));
});

test("open-redirect guard on the return path", () => {
  assert.equal(safeReturnPath("//evil.com"), "/");
  assert.equal(safeReturnPath("https://evil.com"), "/");
  assert.equal(safeReturnPath("/cards/1"), "/cards/1");
});

test("account-deletion challenge is the hex sha256 of code + token + endpoint", () => {
  assert.equal(challengeResponse("a", "b", "c"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("an existing unpublished offer for the SKU is adopted, not duplicated", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: null });
  const calls: { url: string; method: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("frankfurter") || url.includes("bundesbank.de")) return new Response('{"base":"EUR","date":"2026-12-14","rates":{"USD":1.0}}', { status: 200 });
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
  const ops: string[] = [];
  const nulled: Record<string, string[]> = {};
  const db = {
    from(table: string) {
      const b: any = {};
      b.select = () => b;
      b.eq = () => (table === "ebay_tokens" && !b.deleting ? Promise.resolve({ data: owners.map((user_id) => ({ user_id })), error: null }) : b);
      b.delete = () => ((b.deleting = true), b);
      b.update = (cols: Record<string, unknown>) => ((b.cols = cols), b);
      b.in = () => {
        ops.push(`${b.cols ? "update" : "delete"}:${table}`);
        if (b.cols) nulled[table] = Object.entries(b.cols).filter(([, v]) => v === null).map(([k]) => k);
        return Promise.resolve({ error: table === failTable ? { message: "boom" } : null });
      };
      return b;
    },
  };
  return { db, ops, nulled };
}

test("erase: removes listings and tokens, nulls the ebay ids on lots and sales, reports the count", async () => {
  const { db, ops, nulled } = eraseDb();
  assert.deepEqual(await eraseEbayData(db, { userId: "e1", username: null }), { erased: 1, failed: [] });
  assert.deepEqual(ops, ["delete:listings", "update:lots", "update:sales", "delete:ebay_tokens"]);
  assert.deepEqual(nulled.lots, ["ebay_sku", "ebay_offer_id", "ebay_item_id"]);
  assert.deepEqual(nulled.sales, ["ebay_item_id", "ebay_transaction_id"]);
});

test("erase: a failed step is reported, the other data steps still run, the token row stays for the retry", async () => {
  const { db, ops } = eraseDb("listings");
  const r = await eraseEbayData(db, { userId: "e1", username: null });
  assert.deepEqual(r.failed, ["listings: boom"]);
  assert.equal(r.erased, 0);
  assert.deepEqual(ops, ["delete:listings", "update:lots", "update:sales"]); // no token delete: a retried notice must still find the owner
});

// --- timeouts and concurrency (hardening) ---------------------------------------------------------------

/** A fetch that never answers but honours the abort signal, like a hung eBay connection. */
const hangs = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    if (init?.signal?.aborted) return reject(init.signal.reason);
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
  });

test("ebayFetch: a call that never answers times out with a plain-words error, and is not retried", async () => {
  let calls = 0;
  const f = (url: string, init?: RequestInit) => (calls++, hangs(url, init));
  await assert.rejects(ebayFetch("https://x", { method: "POST" }, withDeadline(f, 20), async () => {}, { retry5xx: false }), (e: unknown) => e instanceof DraftError && e.code === "ebay_error" && /did not answer in time/.test(e.message));
  assert.equal(calls, 1, "a POST that may have landed is never blindly repeated");
});

test("ebayFetch: a caller's own abort is not reported as an eBay timeout", async () => {
  const ctl = new AbortController();
  const f = (url: string, init?: RequestInit) => { ctl.abort(new Error("cancelled")); return hangs(url, init); };
  await assert.rejects(ebayFetch("https://x", { signal: ctl.signal }, f, async () => {}, {}), /cancelled/);
});

test("createDraft: a hung eBay (token call) surfaces as a timeout, not as 'your connection expired'", async () => {
  const { db } = fakeDb({ card, token: true, existing: null });
  const f = (url: string, init?: RequestInit) => (url.includes("frankfurter") || url.includes("bundesbank") ? mockEbay([])(url, init) : hangs(url, init));
  await assert.rejects(createDraft(card.id, "u-timeout", { db, env, fetch: withDeadline(f as never, 30) as never }), (e: unknown) => e instanceof DraftError && e.code === "ebay_error" && /in time/.test(e.message));
});

test("createDraft: two concurrent calls for one card make ONE offer and ONE listings row", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: null });
  const calls: { url: string; method: string }[] = [];
  const slow = mockEbay(calls);
  const f = async (url: string, init?: RequestInit) => { await new Promise((r) => setTimeout(r, 5)); return slow(url, init); };
  const [a, b] = await Promise.all([
    createDraft(card.id, "u-race", { db, env, fetch: f }),
    createDraft(card.id, "u-race", { db, env, fetch: f }),
  ]);
  assert.equal(a.offerId, "OFFER-7");
  assert.equal(b.offerId, "OFFER-7");
  assert.equal(calls.filter((c) => c.method === "POST" && c.url.endsWith("/offer")).length, 1);
  assert.equal(inserts.length, 1);
  // and it is not stuck: a later call runs fresh
  await createDraft(card.id, "u-race", { db, env, fetch: f });
  assert.equal(inserts.length, 2);
});

test("createDraft: losing the insert race to another instance (unique violation) adopts the winner's draft", async () => {
  let reads = 0;
  const db = {
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "limit"]) b[m] = () => b;
      b.insert = () => b;
      b.single = async () => ({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } });
      b.maybeSingle = async () => {
        if (table === "cards") return { data: card, error: null };
        if (table === "ebay_tokens") return { data: { refresh_token_enc: encrypt("refresh-1", SECRET) }, error: null };
        // first look (before eBay): no draft yet; second look (after the conflict): the other instance's row
        return reads++ === 0 ? { data: null, error: null } : { data: { id: "L-winner", external_id: "OFFER-WINNER" }, error: null };
      };
      return b;
    },
  } as unknown as SupabaseClient;
  const r = await createDraft(card.id, "u-conflict", { db, env, fetch: mockEbay([]) });
  assert.deepEqual([r.offerId, r.listingId, r.already], ["OFFER-WINNER", "L-winner", true]);
});

test("createDraft: a card with no price is refused as no_price before any rate or eBay call", async () => {
  const { db } = fakeDb({ card: { ...card, estimate_cents: null }, token: true, existing: null });
  const calls: { url: string; method: string }[] = [];
  await assert.rejects(createDraft(card.id, "u-noprice", { db, env, fetch: mockEbay(calls) }), (e: unknown) => e instanceof DraftError && e.code === "no_price");
  assert.equal(calls.length, 0);
});

// --- S28a: the draft spec ---------------------------------------------------------------------------------

test("S28a buildOffer: no spec is the unchanged one-click fixed-price body", () => {
  const o = buildOffer(card, "S") as Record<string, unknown>;
  assert.equal(o.format, "FIXED_PRICE");
  assert.equal(o.availableQuantity, 1);
  assert.deepEqual(o.pricingSummary, { price: { value: "45.00", currency: "USD" } });
  for (const k of ["listingDuration", "listingPolicies"]) assert.ok(!(k in o), k);
});

test("S28a buildOffer: auction with start price, Buy It Now and duration", () => {
  const o = buildOffer(card, "S", {}, 5500, { format: "auction", priceCents: 5000, buyItNowCents: 9000, durationDays: 5 }, 9900) as Record<string, unknown>;
  assert.equal(o.format, "AUCTION");
  assert.equal(o.listingDuration, "DAYS_5");
  assert.deepEqual(o.pricingSummary, { price: { value: "55.00", currency: "USD" }, buyItNowPrice: { value: "99.00", currency: "USD" } });
  const plain = buildOffer(card, "S", {}, 5000, { format: "auction", priceCents: 5000 }) as Record<string, unknown>;
  assert.equal(plain.listingDuration, "DAYS_7");
  assert.deepEqual(plain.pricingSummary, { price: { value: "50.00", currency: "USD" } });
});

test("S28a buildOffer: fixed price with Best Offer and quantity is GTC", () => {
  const o = buildOffer(card, "S", {}, 2000, { format: "fixed_price", priceCents: 2000, bestOffer: true, quantity: 3 }) as Record<string, unknown>;
  assert.equal(o.format, "FIXED_PRICE");
  assert.equal(o.listingDuration, "GTC");
  assert.equal(o.availableQuantity, 3);
  assert.deepEqual(o.listingPolicies, { bestOfferTerms: { bestOfferEnabled: true } });
  const pol = { EBAY_FULFILLMENT_POLICY_ID: "f", EBAY_PAYMENT_POLICY_ID: "p", EBAY_RETURN_POLICY_ID: "r" };
  const both = buildOffer(card, "S", pol, 2000, { format: "fixed_price", priceCents: 2000, bestOffer: true }) as { listingPolicies: Record<string, unknown> };
  assert.equal(both.listingPolicies.fulfillmentPolicyId, "f");
  assert.ok(both.listingPolicies.bestOfferTerms);
  assert.ok(!("listingPolicies" in (buildOffer(card, "S", {}, 2000, { format: "fixed_price", priceCents: 2000 }) as object)));
});

test("S28a parseDraftSpec: absent is no spec; every malformed shape is bad_spec", () => {
  assert.equal(parseDraftSpec(undefined), undefined);
  assert.deepEqual(parseDraftSpec({ format: "auction", priceCents: 100, buyItNowCents: 200, durationDays: 10 }), { format: "auction", priceCents: 100, buyItNowCents: 200, durationDays: 10 });
  const bad: unknown[] = [
    "x", [], {}, { format: "dutch", priceCents: 100 }, { format: "auction", priceCents: 0 }, { format: "auction", priceCents: 1.5 }, { format: "auction", priceCents: "5" },
    { format: "auction", priceCents: 100, buyItNowCents: 100 }, { format: "auction", priceCents: 100, buyItNowCents: 50 },
    { format: "auction", priceCents: 100, durationDays: 4 }, { format: "fixed_price", priceCents: 100, durationDays: 7 },
    { format: "fixed_price", priceCents: 100, buyItNowCents: 200 }, { format: "auction", priceCents: 100, bestOffer: true },
    { format: "fixed_price", priceCents: 100, quantity: 0 }, { format: "fixed_price", priceCents: 100, quantity: 11 }, { format: "auction", priceCents: 100, quantity: 2 },
  ];
  for (const b of bad) assert.throws(() => parseDraftSpec(b), (e: unknown) => e instanceof DraftSpecError, JSON.stringify(b));
});

test("S28a createDraft: the spec is passed through, euro converted to USD on price AND Buy It Now, and the listings row records it", async () => {
  const { db, inserts } = fakeDb({ card, token: true, existing: null });
  const calls: { url: string; method: string; body?: string }[] = [];
  const base = mockEbay(calls);
  const f = async (url: string, init?: RequestInit) => {
    if (url.includes("bundesbank") || url.includes("frankfurter")) { calls.push({ url, method: "GET" }); return new Response('{"base":"EUR","date":"2026-12-14","rates":{"USD":1.1}}', { status: 200 }); }
    return base(url, init);
  };
  await createDraft(card.id, "u-spec", { db, env, fetch: f }, { format: "auction", priceCents: 1000, buyItNowCents: 2000, durationDays: 3 });
  const post = JSON.parse(calls.find((c) => c.method === "POST" && c.url.endsWith("/sell/inventory/v1/offer"))!.body!);
  assert.equal(post.format, "AUCTION");
  assert.equal(post.listingDuration, "DAYS_3");
  assert.equal(post.pricingSummary.price.value, "11.00");
  assert.equal(post.pricingSummary.buyItNowPrice.value, "22.00");
  assert.deepEqual(inserts[0].row, { card_id: card.id, channel: "ebay", external_id: "OFFER-7", status: "draft", title: ebayTitle(card), price_cents: 1000, format: "auction" });
});

test("S28a createDraft: a bad spec is refused before any eBay call; a spec prices a card that has no price", async () => {
  const { db } = fakeDb({ card: { ...card, estimate_cents: null }, token: true, existing: null });
  const calls: { url: string; method: string }[] = [];
  await assert.rejects(createDraft(card.id, "u-bad", { db, env, fetch: mockEbay(calls) }, { format: "auction", priceCents: 0 }), (e: unknown) => e instanceof DraftSpecError);
  assert.equal(calls.length, 0);
  const r = await createDraft(card.id, "u-noprice-spec", { db, env, fetch: mockEbay(calls) }, { format: "fixed_price", priceCents: 700 });
  assert.equal(r.offerId, "OFFER-7");
});
