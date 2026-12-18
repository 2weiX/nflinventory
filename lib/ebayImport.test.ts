import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cardIdFromSku, importListings, listingStatus, usdStringToCents, MAX_PAGES, PAGE_SIZE } from "./ebayImport.ts";
import { encrypt } from "./ebayAuth.ts";
import { skuFor } from "./ebayDraft.ts";

const SECRET = "test-encryption-key";
const env = { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "sec", EBAY_RUNAME: "ru", EBAY_TOKEN_ENCRYPTION_KEY: SECRET, EBAY_ENV: "sandbox" };
const CARD = "11111111-2222-3333-4444-555555555555";
const SKU = skuFor(CARD);

type Row = Record<string, unknown>;
/** In-memory supabase stand-in: just the chains lib/ebayImport.ts uses (select/eq/in, insert[.select.single], update.eq). */
function memDb(seed: { cards?: Row[]; listings?: Row[] } = {}) {
  const tables: Record<string, Row[]> = { cards: [...(seed.cards ?? [])], listings: [...(seed.listings ?? [])] };
  let n = 0;
  const db = {
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let op: "select" | "insert" | "update" = "select";
      let patch: Row = {};
      const b: Record<string, unknown> = {};
      const run = () => {
        if (table === "ebay_tokens") return { data: { refresh_token_enc: encrypt("refresh-1", SECRET) }, error: null };
        if (op === "update") { for (const r of tables[table].filter((x) => filters.every((f) => f(x)))) Object.assign(r, patch); return { data: null, error: null }; }
        return { data: tables[table].filter((x) => filters.every((f) => f(x))), error: null };
      };
      b.select = () => b;
      b.eq = (c: string, v: unknown) => (filters.push((r) => r[c] === v), b);
      b.in = (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b);
      b.maybeSingle = async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: null }; };
      b.insert = (row: Row) => { op = "insert"; patch = { id: `${table}-${++n}`, ...row }; tables[table].push(patch); return b; };
      b.update = (p: Row) => { op = "update"; patch = p; return b; };
      b.single = async () => ({ data: patch, error: null });
      b.then = (res: (v: unknown) => void) => res(op === "insert" ? { error: null } : run());
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, tables };
}

type Offer = Record<string, unknown>;
const offer = (over: Offer = {}): Offer => ({ sku: SKU, offerId: "O1", status: "PUBLISHED", format: "FIXED_PRICE", pricingSummary: { price: { value: "11.00", currency: "USD" } }, ...over });

/** eBay + FX faked at fetch. pages: the offers per inventory page (page i = GET /inventory_item offset i*PAGE_SIZE); each offer's sku
 *  becomes an inventory item and is answered by GET /offer?sku=. noOffer: extra inventory items (on page 0) whose SKU has no offer. */
function net(pages: Offer[][], opts: { rate?: number | null; hasNext?: boolean; titles?: boolean; noOffer?: string[] } = {}) {
  const calls: string[] = [];
  const rate = opts.rate === undefined ? 1.1 : opts.rate;
  const f = async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("bundesbank.de") || url.includes("frankfurter")) {
      return rate === null ? new Response("nope", { status: 500 }) : new Response(JSON.stringify({ base: "EUR", date: "2026-12-18", rates: { USD: rate } }), { status: 200 });
    }
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.includes("/sell/inventory/v1/inventory_item")) {
      const offset = Number(new URL(url).searchParams.get("offset"));
      const i = offset / PAGE_SIZE;
      const skus = [...new Set((pages[i] ?? []).map((o) => String(o.sku)))];
      if (i === 0) skus.push(...(opts.noOffer ?? []));
      const inventoryItems = skus.map((sku) => (opts.titles === false ? { sku } : { sku, product: { title: `Title of ${sku}` } }));
      const body: Record<string, unknown> = { inventoryItems };
      if (opts.hasNext ?? i < pages.length - 1) body.next = "more";
      return new Response(JSON.stringify(body), { status: 200 });
    }
    if (url.includes("/sell/inventory/v1/offer")) {
      const sku = new URL(url).searchParams.get("sku");
      if (!sku) return new Response(JSON.stringify({ errors: [{ errorId: 25707 }] }), { status: 400 }); // the unfiltered call must never happen
      const offers = pages.flat().filter((o) => o.sku === sku);
      if (!offers.length) return new Response(JSON.stringify({ errors: [{ errorId: 25713 }] }), { status: 404 });
      return new Response(JSON.stringify({ offers }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  return {
    f, calls,
    offerCalls: () => calls.filter((c) => c.includes("/sell/inventory/v1/offer")),
    itemCalls: () => calls.filter((c) => c.includes("/sell/inventory/v1/inventory_item")),
  };
}

test("helpers: sku round-trip, status map, usd string", () => {
  assert.equal(cardIdFromSku(SKU), CARD);
  assert.equal(cardIdFromSku("MY-CUSTOM-SKU"), null);
  assert.equal(cardIdFromSku("abc"), null);
  assert.equal(listingStatus({ status: "ACTIVE" }), "active");
  assert.equal(listingStatus({ status: "PUBLISHED", listingId: "L9" }), "active");
  assert.equal(listingStatus({ status: "UNPUBLISHED" }), "draft"); // eBay's draft state imports (C024-era ruling: drafts import too)
  assert.equal(listingStatus({ status: "PUBLISHED" }), "draft");
  assert.equal(listingStatus({ status: "ENDED" }), null);
  assert.equal(listingStatus({ status: "DRAFT" }), null);
  assert.equal(usdStringToCents("12.3"), 1230);
  assert.equal(usdStringToCents("0.07"), 7);
  assert.equal(usdStringToCents("abc"), null);
});

test("sku round-trip links to the user's own card; USD converts to EUR cents half-up", async () => {
  const { db, tables } = memDb({ cards: [{ id: CARD, user_id: "u1" }] });
  const n = net([[offer({ status: "ACTIVE", listingId: "L1", pricingSummary: { price: { value: "11.00", currency: "USD" } } })]], { rate: 1.1 });
  const r = await importListings("u1", { db, env, fetch: n.f });
  assert.deepEqual([r.imported, r.linked, r.skipped], [0, 1, 0]);
  assert.equal(tables.cards.length, 1, "no new card");
  assert.equal(tables.listings.length, 1);
  assert.deepEqual({ ...tables.listings[0] }, { ...tables.listings[0], card_id: CARD, channel: "ebay", status: "active", external_id: "L1", price_cents: 1000, format: "fixed_price" });
  // half-up: 1005 usd cents / 1.1 = 913.63.. -> 914
  const m = memDb({ cards: [{ id: CARD, user_id: "u1" }] });
  await importListings("u1", { db: m.db, env, fetch: net([[offer({ pricingSummary: { price: { value: "10.05", currency: "USD" } } })]]).f });
  assert.equal(m.tables.listings[0].price_cents, 914);
  assert.equal(m.tables.listings[0].external_id, "O1", "a draft keeps the offer id");
});

test("foreign sku becomes a new unverified, empty card; another user's card id does not link", async () => {
  const { db, tables } = memDb({ cards: [{ id: CARD, user_id: "someone-else" }] });
  const n = net([[offer({ sku: "MY-OWN-SKU" }), offer({ offerId: "O2" })]]);
  const r = await importListings("u1", { db, env, fetch: n.f });
  assert.deepEqual([r.imported, r.linked, r.skipped], [2, 0, 0]);
  const created = tables.cards.filter((c) => c.user_id === "u1");
  assert.equal(created.length, 2);
  for (const c of created) assert.deepEqual([c.player_names, c.card_number, c.unverified, c.set_name], ["", "", true, undefined]);
  assert.match(String(created[0].notes), /MY-OWN-SKU/);
  assert.equal(tables.listings[0].title, "Title of MY-OWN-SKU", "the real eBay title is kept");
});

test("idempotent: the second run links instead of duplicating", async () => {
  const { db, tables } = memDb();
  const pages = [[offer({ sku: "FOREIGN-1", offerId: "O5", status: "ACTIVE", listingId: "L5" }), offer({ sku: "FOREIGN-2", offerId: "O6" })]];
  const first = await importListings("u1", { db, env, fetch: net(pages).f });
  assert.deepEqual([first.imported, first.linked], [2, 0]);
  const second = await importListings("u1", { db, env, fetch: net(pages).f });
  assert.deepEqual([second.imported, second.linked, second.skipped], [0, 2, 0]);
  assert.equal(tables.cards.length, 2);
  assert.equal(tables.listings.length, 2);
  // a draft that went live between runs is matched by its offer id and takes the listing id
  const live = await importListings("u1", { db, env, fetch: net([[offer({ sku: "FOREIGN-2", offerId: "O6", status: "PUBLISHED", listingId: "L6" })]]).f });
  assert.equal(live.linked, 1);
  assert.equal(tables.listings.length, 2);
  assert.deepEqual([tables.listings[1].status, tables.listings[1].external_id], ["active", "L6"]);
});

test("unsupported statuses (ENDED and unknown) are skipped with a note", async () => {
  const { db, tables } = memDb();
  const r = await importListings("u1", { db, env, fetch: net([[offer({ status: "ENDED" }), offer({ offerId: undefined }), offer({ offerId: "O8", status: "INVALID" }), offer({ offerId: "O9", status: "DRAFT" })]]).f });
  assert.equal(r.skipped, 4);
  assert.equal(r.notes.length, 4);
  assert.equal(tables.cards.length + tables.listings.length, 0);
});

test("an UNPUBLISHED offer is eBay's draft state and imports as a draft listing", async () => {
  const { db, tables } = memDb({ cards: [{ id: CARD, user_id: "u1" }] });
  const r = await importListings("u1", { db, env, fetch: net([[offer({ sku: SKU, offerId: "OD1", status: "UNPUBLISHED" })]]).f });
  assert.equal(r.linked, 1); // the offer's SKU round-trips to the owner's own card: it links instead of creating one
  assert.equal(tables.listings[0].status, "draft");
  assert.equal(tables.listings[0].external_id, "OD1");
  assert.equal(tables.listings[0].card_id, CARD);
});

test("a missing eBay title is reported and the row falls back to sku + offer id", async () => {
  const { db, tables } = memDb();
  const r = await importListings("u1", { db, env, fetch: net([[offer({ sku: "NOTITLE", offerId: "O3" })]], { titles: false }).f });
  assert.equal(r.imported, 1);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /NOTITLE.*no title/);
  assert.match(String(tables.listings[0].title), /NOTITLE.*O3/);
});

test("pagination walks inventory pages, stops on the last page, and caps at 10 pages", async () => {
  const mk = (i: number) => [offer({ sku: `F${i}`, offerId: `O${i}` })];
  const two = net([mk(1), mk(2)]);
  const r = await importListings("u1", { db: memDb().db, env, fetch: two.f });
  assert.equal(r.imported, 2, "an offer on the second inventory page is imported");
  assert.equal(two.itemCalls().length, 2);
  assert.ok(two.itemCalls()[0].includes(`marketplace_id=EBAY_US&limit=${PAGE_SIZE}&offset=0`));
  assert.ok(two.itemCalls()[1].includes(`offset=${PAGE_SIZE}`));
  assert.equal(two.offerCalls().length, 2, "one offer lookup per sku");
  assert.ok(two.offerCalls().every((c) => c.startsWith("GET ") && c.includes("&sku=")), "read-only, always filtered by sku");

  const endless = net(Array.from({ length: 30 }, (_, i) => mk(i)), { hasNext: true });
  const capped = await importListings("u1", { db: memDb().db, env, fetch: endless.f });
  assert.equal(endless.itemCalls().length, MAX_PAGES);
  assert.equal(capped.truncated, true);
  assert.equal(capped.imported, MAX_PAGES);
});

test("an inventory item without an offer is skipped with a note", async () => {
  const { db, tables } = memDb();
  const n = net([[offer({ sku: "HASOFFER" })]], { noOffer: ["BARE1"] });
  const r = await importListings("u1", { db, env, fetch: n.f });
  assert.deepEqual([r.imported, r.linked, r.skipped], [1, 0, 1]);
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0], /^BARE1: inventory item without an offer - not a listing$/);
  assert.equal(tables.listings.length, 1);
});

test("sku is url-encoded in the per-sku offer lookup", async () => {
  const n = net([[offer({ sku: "A B/C" })]]);
  await importListings("u1", { db: memDb().db, env, fetch: n.f });
  assert.ok(n.offerCalls()[0].includes("sku=A%20B%2FC"));
});

test("no FX rate: the run is refused before any inventory is read or row written", async () => {
  const { db, tables } = memDb();
  const n = net([[offer()]], { rate: null });
  await assert.rejects(importListings("u1", { db, env, fetch: n.f }), (e: unknown) => (e as { code?: string }).code === "ebay_error" && /rate is unavailable/.test((e as Error).message));
  assert.equal(n.itemCalls().length + n.offerCalls().length, 0);
  assert.equal(tables.cards.length + tables.listings.length, 0);
});

test("no eBay connection / no config are plain refusals", async () => {
  await assert.rejects(importListings("u1", { db: memDb().db, env: {}, fetch: net([]).f }), (e: unknown) => (e as { code?: string }).code === "not_configured");
});
