import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cardIdFromSku, importListings, listingStatus, parseActiveList, usdStringToCents, MAX_PAGES, PAGE_SIZE, TRADING_PAGE_SIZE } from "./ebayImport.ts";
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
      let op: "select" | "insert" | "update" | "delete" = "select";
      let patch: Row = {};
      const b: Record<string, unknown> = {};
      const run = () => {
        if (table === "ebay_tokens") return { data: { refresh_token_enc: encrypt("refresh-1", SECRET) }, error: null };
        if (op === "update") { for (const r of tables[table].filter((x) => filters.every((f) => f(x)))) Object.assign(r, patch); return { data: null, error: null }; }
        if (op === "delete") { const gone = tables[table].filter((x) => filters.every((f) => f(x))); tables[table] = tables[table].filter((x) => !filters.every((f) => f(x))); return { data: gone, error: null }; }
        return { data: tables[table].filter((x) => filters.every((f) => f(x))), error: null };
      };
      b.select = () => b;
      b.eq = (c: string, v: unknown) => (filters.push((r) => r[c] === v), b);
      b.in = (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b);
      b.maybeSingle = async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: null }; };
      b.insert = (row: Row) => { op = "insert"; patch = { id: `${table}-${++n}`, ...row }; tables[table].push(patch); return b; };
      b.update = (p: Row) => { op = "update"; patch = p; return b; };
      b.delete = () => { op = "delete"; return b; };
      b.single = async () => ({ data: patch, error: null });
      b.then = (res: (v: unknown) => void) => res(op === "insert" ? { error: null } : run());
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, tables };
}

type Offer = Record<string, unknown>;
const offer = (over: Offer = {}): Offer => ({ sku: SKU, offerId: "O1", status: "PUBLISHED", format: "FIXED_PRICE", pricingSummary: { price: { value: "11.00", currency: "USD" } }, ...over });

type Live = { id?: string; sku?: string; title?: string; price?: string; type?: string; cur?: string };
const xmlItem = (l: Live) => `<Item>${l.id === undefined ? "" : `<ItemID>${l.id}</ItemID>`}${l.sku ? `<SKU>${l.sku}</SKU>` : ""}<Title>${l.title ?? "Live title"}</Title><ListingType>${l.type ?? "FixedPriceItem"}</ListingType><SellingStatus><CurrentPrice currencyID="${l.cur ?? "USD"}">${l.price ?? "22.00"}</CurrentPrice></SellingStatus></Item>`;
const activeList = (items: Live[], total = items.length) => `<?xml version="1.0"?><GetMyeBaySellingResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><ActiveList><ItemArray>${items.map(xmlItem).join("")}</ItemArray><PaginationResult><TotalNumberOfEntries>${total}</TotalNumberOfEntries></PaginationResult></ActiveList></GetMyeBaySellingResponse>`;

/** eBay + FX faked at fetch. pages: the offers per inventory page (page i = GET /inventory_item offset i*PAGE_SIZE); each offer's sku
 *  becomes an inventory item and is answered by GET /offer?sku=. noOffer: extra inventory items (on page 0) whose SKU has no offer. */
function net(pages: Offer[][], opts: { rate?: number | null; hasNext?: boolean; titles?: boolean; noOffer?: string[]; live?: Live[][]; liveTotal?: number; tradingStatus?: number; specs?: Record<string, [string, string][]>; gallery?: Record<string, string> } = {}) {
  const calls: string[] = [];
  const tradingHeaders: Record<string, string>[] = [];
  const tradingBodies: string[] = [];
  const listCalls: string[] = [];
  const rate = opts.rate === undefined ? 1.1 : opts.rate;
  const f = async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("bundesbank.de") || url.includes("frankfurter")) {
      return rate === null ? new Response("nope", { status: 500 }) : new Response(JSON.stringify({ base: "EUR", date: "2026-12-18", rates: { USD: rate } }), { status: 200 });
    }
    if (url.endsWith("/ws/api.dll")) {
      tradingHeaders.push(init?.headers as Record<string, string>);
      const body = String(init?.body);
      tradingBodies.push(body);
      if (/<GetItemRequest/.test(body)) {
        const id = /<ItemID>([^<]*)<\/ItemID>/.exec(body)?.[1] ?? "";
        const pairs = (opts.specs?.[id] ?? []) as [string, string][];
        const xml = pairs.map(([n, v]) => `<NameValueList><Name>${n}</Name><Value>${v}</Value></NameValueList>`).join("");
        const gallery = opts.gallery?.[id] ? `<PictureDetails><GalleryURL>${opts.gallery[id]}</GalleryURL></PictureDetails>` : "";
        return new Response(`<?xml version="1.0"?><GetItemResponse><Ack>Success</Ack><Item>${gallery}<ItemSpecifics>${xml}</ItemSpecifics></Item></GetItemResponse>`, { status: 200 });
      }
      if (opts.tradingStatus) return new Response("<Err/>", { status: opts.tradingStatus });
      const pageNo = Number(/<PageNumber>(\d+)</.exec(body)?.[1]);
      const live = opts.live ?? [];
      listCalls.push(`${init?.method ?? "GET"} ${url}`);
      return new Response(activeList(live[pageNo - 1] ?? [], opts.liveTotal ?? live.flat().length), { status: 200 });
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
    f, calls, tradingHeaders, tradingBodies,
    tradingCalls: () => listCalls, // the ActiveList calls only; GetItem rides the same endpoint and is not counted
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
  const n = net([], { rate: 1.1, live: [[{ id: "111", sku: SKU, price: "11.00" }]] });
  const r = await importListings("u1", { db, env, fetch: n.f });
  assert.deepEqual([r.imported, r.linked, r.skipped], [0, 1, 0]);
  assert.deepEqual(r.cardIds, [CARD]);
  assert.equal(tables.cards.length, 1, "no new card");
  assert.equal(tables.listings.length, 1);
  assert.deepEqual({ ...tables.listings[0] }, { ...tables.listings[0], card_id: CARD, channel: "ebay", status: "active", external_id: "111", price_cents: 1000, format: "fixed_price" });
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
  for (const c of created) assert.deepEqual([c.player_names, c.card_number, c.unverified, c.set_name], ["", "", true, null]);
  assert.match(String(created[0].notes), /MY-OWN-SKU/);
  assert.equal(tables.listings[0].title, "Title of MY-OWN-SKU", "the real eBay title is kept");
});

test("idempotent: the second run links instead of duplicating", async () => {
  const { db, tables } = memDb();
  const pages = [[offer({ sku: "FOREIGN-2", offerId: "O6" })]];
  const live: Live[][] = [[{ id: "555", sku: "FOREIGN-1" }]];
  const first = await importListings("u1", { db, env, fetch: net(pages, { live }).f });
  assert.deepEqual([first.imported, first.linked], [2, 0]);
  assert.deepEqual([...first.cardIds].sort(), tables.cards.map((c) => String(c.id)).sort(), "cardIds: every created card");
  const second = await importListings("u1", { db, env, fetch: net(pages, { live }).f });
  assert.deepEqual([second.imported, second.linked, second.skipped], [0, 2, 0]);
  assert.deepEqual([...second.cardIds].sort(), [...first.cardIds].sort(), "cardIds: linked cards are reported too");
  assert.equal(tables.cards.length, 2);
  assert.equal(tables.listings.length, 2);
  // the draft went live: the inventory pass ignores it (Trading owns live listings), nothing changes or duplicates
  const wentLive = await importListings("u1", { db, env, fetch: net([[offer({ sku: "FOREIGN-2", offerId: "O6", status: "PUBLISHED", listingId: "L6" })]], { live }).f });
  assert.deepEqual([wentLive.imported, wentLive.skipped], [0, 0]);
  assert.equal(tables.listings.length, 2);
  assert.deepEqual(tables.listings.map((l) => [l.status, l.external_id]).sort(), [["active", "555"], ["draft", "O6"]]);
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

test("the Trading source imports EUR prices natively (the owner's account currency); the inventory source refuses them", async () => {
  const { db, tables } = memDb({ cards: [{ id: CARD, user_id: "u1" }] });
  // Trading-shaped EUR listing: imports as-is, no USD conversion
  const rEur = await importListings("u1", { db, env, fetch: net([], { live: [[{ id: "111", sku: SKU, price: "12.50", cur: "EUR" }]] }).f });
  assert.equal(rEur.linked, 1);
  assert.equal(tables.listings[0].price_cents, 1250); // euro cents, stored untouched
  assert.equal(tables.listings[0].status, "active");
  // inventory-API EUR offer (EBAY_US never speaks EUR): refused with a note
  const m = memDb({ cards: [{ id: CARD, user_id: "u1" }] });
  const rRef = await importListings("u1", { db: m.db, env, fetch: net([[offer({ sku: SKU, offerId: "OEUR2", status: "UNPUBLISHED", pricingSummary: { price: { value: "12.50", currency: "EUR" } } })]]).f });
  assert.equal(rRef.linked + rRef.imported, 0);
  assert.ok(rRef.notes.some((n) => n.includes("not supported")));
});
test("Seller-Hub SKUs that are card numbers link by normalized card number, and a shell card from a past import is repaired in place", async () => {
  const { db, tables } = memDb({ cards: [
    { id: CARD, user_id: "u1", card_number: "#RVA-FM" },        // his real card, hashtag+dashes
    { id: "shell1", user_id: "u1", card_number: "", player_names: "", unverified: true, notes: "Imported from eBay (SKU RVA-FM, listing 301)." },
  ] });
  // the listing sits on the shell from a past run (the bug this repairs)
  tables.listings.push({ id: "L1", user_id: "u1", card_id: "shell1", channel: "ebay", external_id: "301", status: "active", price_cents: null, format: "fixed_price", title: "Live title" });
  const r = await importListings("u1", { db, env, fetch: net([], { live: [[{ id: "301", sku: "RVA-FM", price: "12.50", cur: "EUR" }]] }).f });
  assert.equal(r.linked, 1);
  assert.deepEqual(r.cardIds, [CARD], "a healed shell reports the real card, not the deleted shell");
  const l = tables.listings.find((x) => x.external_id === "301");
  assert.ok(l, "the listing row exists");
  assert.equal(l?.card_id, CARD, "the listing moved to the real card");
  assert.equal(tables.cards.find((c) => c.id === "shell1"), undefined, "the shell card is gone");
  // a card-number sku with no uuid match creates no shell anymore: it links straight to the numbered card
  const m = memDb({ cards: [{ id: "c82", user_id: "u1", card_number: "82" }] });
  const r2 = await importListings("u1", { db: m.db, env, fetch: net([], { live: [[{ id: "302", sku: "#82", price: "5.00", cur: "EUR" }]] }).f });
  assert.equal(r2.linked, 1);
  assert.equal(m.tables.cards.length, 1, "no shell created");
  assert.equal(m.tables.listings[0].card_id, "c82");
  // a genuinely unknown sku still creates an unverified card (unchanged)
  const u = memDb({ cards: [{ id: CARD, user_id: "u1", card_number: "#RVA-FM" }] });
  const r3 = await importListings("u1", { db: u.db, env, fetch: net([], { live: [[{ id: "303", sku: "ZZ-Z9", price: "5.00", cur: "EUR" }]] }).f });
  assert.equal(r3.imported, 1);
  assert.equal(u.tables.cards.length, 2);
});

test("a listing title fills the new card's identity (number, player, year); a shell card gains it on re-import", async () => {
  const u = memDb();
  const r = await importListings("u1", { db: u.db, env, fetch: net([], { live: [[{ id: "401", sku: "NEW-1", title: "#41 Drake Maye Rookie Auto 2024 Panini", price: "9.99", cur: "EUR" }]] }).f });
  assert.equal(r.imported, 1);
  const c = u.tables.cards[0];
  assert.equal(c.card_number, "41");
  assert.equal(c.player_names, "Drake Maye");
  assert.equal(c.year, 2024);
  assert.equal(c.unverified, true);

  // a shell from an earlier run gains the identity in place (no card created)
  const m = memDb({ cards: [{ id: "shell2", user_id: "u1", card_number: "", player_names: "", unverified: true, notes: "Imported from eBay (SKU NEW-2, listing 402)." }] });
  m.tables.listings.push({ id: "L2", user_id: "u1", card_id: "shell2", channel: "ebay", external_id: "402", status: "active", price_cents: null, format: "fixed_price", title: "t" });
  const r2 = await importListings("u1", { db: m.db, env, fetch: net([], { live: [[{ id: "402", sku: "NEW-2", title: "#7 CJ Stroud Rookie 2023", price: "8.00", cur: "EUR" }]] }).f });
  assert.equal(r2.linked, 1);
  assert.equal(m.tables.cards.length, 1, "no new card");
  const shell = m.tables.cards[0];
  assert.equal(shell.card_number, "7");
  assert.equal(shell.player_names, "CJ Stroud");
  assert.equal(shell.year, 2023);
});


test("eBay ItemSpecifics fill the card identity: player, number, year, set, brand, team, parallel, subset, serial, auto, patch", async () => {
  const u = memDb();
  const r = await importListings("u1", { db: u.db, env, fetch: net([], {
    live: [[{ id: "501", sku: "SP-1", title: "#82 KC Concepcion Rookie BOOKEND", price: "99.0", cur: "EUR" }]],
    specs: { "501": [["Spieler/Sportler", "KC Concepcion"], ["Kartennummer", "82"], ["Saison", "2026"], ["Edition", "2026 Topps Midnight"], ["Hersteller", "Topps"], ["Team", "Cleveland Browns"], ["Parallel/Variante", "Equinox"], ["Kartenname", "Base"], ["Auflage", "20"], ["Mit Autogramm", "Nein"], ["Besonderheiten", "Mit Seriennummer"]] },
  }).f });
  assert.equal(r.imported, 1);
  const c = u.tables.cards[0];
  assert.equal(c.player_names, "KC Concepcion");
  assert.equal(c.card_number, "82");
  assert.equal(c.year, 2026);
  assert.equal(c.set_name, "2026 Topps Midnight");
  assert.equal(c.brand, "Topps");
  assert.equal(c.team, "Cleveland Browns");
  assert.equal(c.parallel, "Equinox");
  assert.equal(c.subset, "Base");
  assert.equal(c.serial_to, 20);
  assert.equal(c.is_auto, false);
  assert.equal(c.is_rookie, true); // from the title
});

test("the listing's gallery photo lands on the card as photo_url (fill only when empty)", async () => {
  const u = memDb();
  await importListings("u1", { db: u.db, env, fetch: net([], {
    live: [[{ id: "701", sku: "P-1", title: "#9 Bijan Robinson Rookie", price: "10.00", cur: "EUR" }]],
    specs: { "701": [["Spieler/Sportler", "Bijan Robinson"]] },
    gallery: { "701": "https://i.ebayimg.com/images/g/abc/s-l1600.jpg" },
  }).f });
  assert.equal(u.tables.cards[0].photo_url, "https://i.ebayimg.com/images/g/abc/s-l1600.jpg");
});
test("a failed GetItem costs the item its specs, not the run: the title parse still fills the shell", async () => {
  const m = memDb({ cards: [{ id: "shell3", user_id: "u1", card_number: "", player_names: "", unverified: true, notes: "Imported from eBay (SKU X-9, listing 502)." }] });
  m.tables.listings.push({ id: "L3", user_id: "u1", card_id: "shell3", channel: "ebay", external_id: "502", status: "active", price_cents: null, format: "fixed_price", title: "t" });
  const r = await importListings("u1", { db: m.db, env, fetch: net([], {
    live: [[{ id: "502", sku: "X-9", title: "#12 C.J. Stroud Rookie Auto 2023", price: "5.00", cur: "EUR" }]],
    tradingStatus: 0, specs: {},
  }).f });
  assert.equal(r.linked, 1);
  const shell = m.tables.cards[0];
  assert.equal(shell.player_names, "C.J. Stroud");
  assert.equal(shell.card_number, "12");
  assert.equal(shell.year, 2023);
});

test("a card that already has the title-parsed identity gains the EMPTY attribute fields from ItemSpecifics; a hand edit is never overwritten", async () => {
  // the card has player+number from the title pass, but no set/team/parallel
  const m = memDb({ cards: [{ id: "c1", user_id: "u1", card_number: "82", player_names: "KC Concepcion", year: 2026, unverified: true, notes: "Imported from eBay (SKU 82, listing 601)." }] });
  m.tables.listings.push({ id: "L6", user_id: "u1", card_id: "c1", channel: "ebay", external_id: "601", status: "active", price_cents: 9900, format: "fixed_price", title: "t" });
  const r = await importListings("u1", { db: m.db, env, fetch: net([], {
    live: [[{ id: "601", sku: "82", title: "#82 KC Concepcion Rookie BOOKEND", price: "99.0", cur: "EUR" }]],
    specs: { "601": [["Spieler/Sportler", "KC Concepcion"], ["Kartennummer", "82"], ["Edition", "2026 Topps Midnight"], ["Hersteller", "Topps"], ["Team", "Cleveland Browns"], ["Parallel/Variante", "Equinox"], ["Kartenname", "Base"], ["Auflage", "20"]] },
  }).f });
  assert.equal(r.linked, 1);
  const c = m.tables.cards[0];
  assert.equal(c.player_names, "KC Concepcion", "the existing player is kept");
  assert.equal(c.set_name, "2026 Topps Midnight");
  assert.equal(c.brand, "Topps");
  assert.equal(c.team, "Cleveland Browns");
  assert.equal(c.parallel, "Equinox");
  assert.equal(c.subset, "Base");
  assert.equal(c.serial_to, 20);
  // the second run changes nothing (idempotent)
  const r2 = await importListings("u1", { db: m.db, env, fetch: net([], {
    live: [[{ id: "601", sku: "82", title: "#82 KC Concepcion Rookie BOOKEND", price: "99.0", cur: "EUR" }]],
    specs: { "601": [["Edition", "2026 Topps Midnight"], ["Team", "Cleveland Browns"]] },
  }).f });
  assert.equal(r2.linked, 1);
  assert.equal(r2.healed, 0);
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

test("two sources: a Trading page (sku link + unknown sku) and an inventory UNPUBLISHED draft are each imported once", async () => {
  const { db, tables } = memDb({ cards: [{ id: CARD, user_id: "u1" }] });
  const n = net([[offer({ sku: "DRAFT-SKU", offerId: "OD1", status: "UNPUBLISHED" })]], {
    live: [[{ id: "301", sku: SKU, price: "11.00", title: "Linked" }, { id: "302", sku: "RVA-FM", title: "Rookie & Co", type: "Chinese", price: "5.50" }]],
  });
  const r = await importListings("u1", { db, env, fetch: n.f });
  assert.deepEqual([r.imported, r.linked, r.skipped], [2, 1, 0]);
  assert.equal(tables.listings.length, 3);
  const byExt = (id: string) => tables.listings.find((l) => l.external_id === id)!;
  assert.deepEqual([byExt("301").card_id, byExt("301").status, byExt("301").price_cents, byExt("301").format, byExt("301").title], [CARD, "active", 1000, "fixed_price", "Linked"]);
  assert.deepEqual([byExt("302").status, byExt("302").price_cents, byExt("302").format, byExt("302").title], ["active", 500, "auction", "Rookie & Co"]);
  assert.equal(byExt("OD1").status, "draft");
  assert.equal(tables.cards.filter((c) => c.unverified).length, 2, "one new card for the unknown live sku, one for the draft");
  // the call: right endpoint, headers, token only in the IAF header, a read
  assert.equal(n.tradingCalls().length, 1);
  assert.match(n.tradingCalls()[0], /^POST https:\/\/api\.sandbox\.ebay\.com\/ws\/api\.dll$/);
  const h = n.tradingHeaders[0];
  assert.deepEqual([h["X-EBAY-API-CALL-NAME"], h["X-EBAY-API-COMPATIBILITY-LEVEL"], h["X-EBAY-API-IAF-TOKEN"], h["X-EBAY-API-SITEID"]], ["GetMyeBaySelling", "1489", "at", "0"]);
  assert.ok(!n.tradingBodies[0].includes("at</") && /<EntriesPerPage>200</.test(n.tradingBodies[0]) && /<ActiveList>/.test(n.tradingBodies[0]));
  // a second run links everything, creates nothing
  const again = await importListings("u1", { db, env, fetch: n.f });
  assert.deepEqual([again.imported, again.linked], [0, 3]);
  assert.equal(tables.listings.length, 3);
});

test("dedupe: the same listing from both sources, and a draft row that went live for the same card, make one row", async () => {
  const { db, tables } = memDb({ cards: [{ id: CARD, user_id: "u1" }] });
  const both = net([[offer({ sku: "SHARED", offerId: "OS", status: "PUBLISHED", listingId: "777" })]], { live: [[{ id: "777", sku: "SHARED" }]] });
  const r = await importListings("u1", { db, env, fetch: both.f });
  assert.deepEqual([r.imported, r.linked, r.skipped], [1, 0, 0]);
  assert.equal(tables.listings.filter((l) => l.external_id === "777").length, 1);
  // draft for an own card, later live under a classic item id with the same sku
  await importListings("u1", { db, env, fetch: net([[offer({ sku: SKU, offerId: "OC", status: "UNPUBLISHED" })]]).f });
  assert.equal(tables.listings.filter((l) => l.card_id === CARD).length, 1);
  const live = await importListings("u1", { db, env, fetch: net([], { live: [[{ id: "888", sku: SKU }]] }).f });
  assert.deepEqual([live.imported, live.linked], [0, 1]);
  const mine = tables.listings.filter((l) => l.card_id === CARD);
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].status, mine[0].external_id], ["active", "888"]);
});

test("trading pagination: walks pages until TotalNumberOfEntries is read, then stops", async () => {
  const page = (from: number, n: number): Live[] => Array.from({ length: n }, (_, i) => ({ id: String(1000 + from + i), sku: `S-${from + i}` }));
  const three = net([], { live: [page(0, TRADING_PAGE_SIZE), page(TRADING_PAGE_SIZE, 5)], liveTotal: TRADING_PAGE_SIZE + 5 });
  const r = await importListings("u1", { db: memDb().db, env, fetch: three.f });
  assert.equal(r.imported, TRADING_PAGE_SIZE + 5);
  assert.equal(three.tradingCalls().length, 2);
  assert.ok(/<PageNumber>2</.test(three.tradingBodies[1]));
  const exact = net([], { live: [page(0, 3)], liveTotal: 3 });
  await importListings("u1", { db: memDb().db, env, fetch: exact.f });
  assert.equal(exact.tradingCalls().length, 1);
  // a lying total with an empty next page cannot loop forever
  const lying = net([], { live: [page(0, 2)], liveTotal: 9999 });
  await importListings("u1", { db: memDb().db, env, fetch: lying.f });
  assert.equal(lying.tradingCalls().length, 2);
});

test("malformed Trading xml: an item without ItemID is skipped, the rest imports", async () => {
  const { db, tables } = memDb();
  const r = await importListings("u1", { db, env, fetch: net([], { live: [[{ sku: "NOID" }, { id: "444", sku: "OK-1" }, { id: "abc", sku: "BAD" }]] , liveTotal: 3 }).f });
  assert.equal(r.imported, 1);
  assert.equal(tables.listings.length, 1);
  assert.equal(tables.listings[0].external_id, "444");
  assert.deepEqual(parseActiveList("<garbage").items, []);
  const p = parseActiveList(activeList([{ id: "1", sku: "A", cur: "EUR" }, { title: "x" }]));
  assert.deepEqual([p.items.length, p.read, p.total, p.items[0].currency], [1, 2, 2, "EUR"]);
});

test("a Trading failure is a warning, the inventory source still imports; a non-USD live price is skipped", async () => {
  const down = await importListings("u1", { db: memDb().db, env, fetch: net([[offer({ sku: "D1", offerId: "OD", status: "UNPUBLISHED" })]], { tradingStatus: 500 }).f, sleep: async () => {} });
  assert.equal(down.imported, 1);
  assert.equal(down.warnings.length, 1);
  assert.match(down.warnings[0], /Live listings could not be read/);
  // Trading prices are the owner's account currency: EUR imports natively now (live 18 Dec), a third currency is still refused
  const eur = await importListings("u1", { db: memDb().db, env, fetch: net([], { live: [[{ id: "9", sku: "E1", cur: "EUR" }]] }).f });
  assert.deepEqual([eur.imported, eur.skipped], [1, 0]);
  assert.equal(eur.notes.length, 0);
  const gbp = await importListings("u1", { db: memDb().db, env, fetch: net([], { live: [[{ id: "10", sku: "E2", cur: "GBP" }]] }).f });
  assert.deepEqual([gbp.imported, gbp.skipped], [0, 1]);
  assert.ok(gbp.notes.some((n) => n.includes("GBP")));
});

test("inventory pass is drafts only: ACTIVE and PUBLISHED-with-listing offers are ignored, and a draft row that Trading finds live is updated in place", async () => {
  const { db, tables } = memDb({ cards: [{ id: CARD, user_id: "u1" }] });
  const inv = [[offer({ sku: SKU, offerId: "OD", status: "UNPUBLISHED" }), offer({ sku: "A-1", offerId: "OA", status: "ACTIVE", listingId: "901" }), offer({ sku: "P-1", offerId: "OP", status: "PUBLISHED", listingId: "902" })]];
  const first = await importListings("u1", { db, env, fetch: net(inv).f });
  assert.deepEqual([first.imported, first.linked, first.skipped], [0, 1, 0]);
  assert.equal(tables.listings.length, 1, "only the draft is imported from the inventory API");
  assert.deepEqual([tables.listings[0].card_id, tables.listings[0].status, tables.listings[0].external_id], [CARD, "draft", "OD"]);
  const rowId = tables.listings[0].id;
  // the draft goes live: Trading reports it under the same SKU, the inventory offer now reads ACTIVE
  const live = [[offer({ sku: SKU, offerId: "OD", status: "ACTIVE", listingId: "903" })]];
  const second = await importListings("u1", { db, env, fetch: net(live, { live: [[{ id: "903", sku: SKU, price: "11.00", title: "Now live" }]] }).f });
  assert.deepEqual([second.imported, second.linked, second.skipped], [0, 1, 0]);
  assert.equal(tables.listings.length, 1, "same row, no duplicate");
  assert.deepEqual([tables.listings[0].id, tables.listings[0].status, tables.listings[0].external_id], [rowId, "active", "903"]);
});
