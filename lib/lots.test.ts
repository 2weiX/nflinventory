import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DraftError, createDraft } from "./ebayDraft.ts";
import { activeListingBlock, lotMemberBlock } from "./lotGuard.ts";
import { encrypt } from "./ebayAuth.ts";
import { buildLotInventoryItem, buildLotOffer, cancelLot, createLotDraft, markLotSold, publishLot } from "./lotDraft.ts";
import {
  individualListingBlock, isLotSku, lotAspects, lotBlock, lotCondition, lotDescription, lotSku, lotTitle, soldCascade, splitPrice, type LotCard,
} from "./lots.ts";

const base = {
  year: 2026, brand: "Topps", set_name: "Chrome", subset: null, team: "Bears", jersey_number: null, parallel: null, serial_to: null,
  serial_number: null, is_rookie: false, is_auto: false, auto_type: null, is_patch: false, grader: null, grade: null, grading_candidate: null,
  cost_cents: null, comp_cents: null, estimate_cents: 500, list_price_cents: null, status: "in_stock" as const, ebay_epid: null,
  ebay_catalog_title: null, ebay_reference_ids: null, price_source_url: null, notes: null, lot_id: null,
};
const mk = (i: number, over: Partial<LotCard> = {}): LotCard => ({ ...base, id: `card-${i}`, card_number: String(100 + i), player_names: `Player ${i}`, ...over });
const cards = (n: number, over: Partial<LotCard> = {}) => Array.from({ length: n }, (_, i) => mk(i + 1, over));

// --- title ---------------------------------------------------------------------------------------------

test("title: the brief's format, set included, within 80 characters", () => {
  assert.equal(lotTitle(cards(3)), "Lot of 3: Player 1, Player 2, Player 3 - 2026 Topps Chrome");
});

test("title: 7 long names never exceed 80 and say how many were left out", () => {
  const long = Array.from({ length: 7 }, (_, i) => mk(i + 1, { player_names: ["Christian McCaffrey", "Patrick Mahomes", "Justin Jefferson", "Amon-Ra St. Brown", "Jahmyr Gibbs", "Brock Bowers", "Caleb Williams"][i] }));
  const t = lotTitle(long);
  assert.ok(t.length <= 80, t);
  assert.match(t, /^Lot of 7: Christian McCaffrey/);
  assert.match(t, /\+\d+ more/);
  assert.ok(!/ -$| ,|,$/.test(t));
});

test("title: mixed sets omit the set; duplicate players are listed once; huge names fall back", () => {
  assert.equal(lotTitle([mk(1), mk(2, { set_name: "Prizm" })]), "Lot of 2: Player 1, Player 2");
  assert.equal(lotTitle([mk(1, { player_names: "Same Guy" }), mk(2, { player_names: "same guy" })]), "Lot of 2: Same Guy - 2026 Topps Chrome");
  const t = lotTitle([mk(1, { player_names: "X".repeat(120) }), mk(2)]);
  assert.ok(t.length <= 80);
  assert.match(t, /^Lot of 2/);
});

// --- description ----------------------------------------------------------------------------------------

test("description lists every card with number and parallel, HTML-escaped", () => {
  const d = lotDescription([mk(1, { parallel: "Gold Refractor", serial_to: 50, is_rookie: true }), mk(2, { player_names: "A <b> & B" })]);
  assert.match(d, /This lot contains 2 cards/);
  assert.match(d, /<li>2026 Topps Chrome #101 Player 1 Gold Refractor \/50 RC<\/li>/);
  assert.match(d, /#102 A &lt;b&gt; &amp; B/);
  assert.equal((d.match(/<li>/g) ?? []).length, 2);
});

// --- condition: the all-graded-by-the-same-grader rule ---------------------------------------------------------

test("condition: ungraded unless EVERY member is graded by the same grader", () => {
  assert.equal(lotCondition(cards(3)).id, "4000");
  assert.equal(lotCondition([mk(1, { grader: "PSA", grade: "10" }), mk(2)]).id, "4000", "one raw card makes the lot ungraded");
  assert.equal(lotCondition([mk(1, { grader: "PSA", grade: "10" }), mk(2, { grader: "BGS", grade: "9" })]).id, "4000", "mixed graders");
});

test("condition: same grader and grade is a graded lot; same grader, different grades is ungraded", () => {
  const same = lotCondition([mk(1, { grader: "PSA", grade: "10" }), mk(2, { grader: "psa", grade: "10" })]);
  assert.equal(same.id, "2750");
  assert.equal(same.descriptors.length, 2);
  const differ = lotCondition([mk(1, { grader: "PSA", grade: "10" }), mk(2, { grader: "PSA", grade: "9" })]);
  // eBay's graded condition needs grader AND grade; a lone grader descriptor would be rejected at publish
  assert.equal(differ.id, "4000");
  assert.deepEqual(differ.descriptors, [{ name: "40001", values: ["400010"] }]);
  assert.equal(lotCondition([mk(1, { grader: "PSA", grade: "9" }), mk(2, { grader: "PSA", grade: "9.0" })]).id, "2750", "9 and 9.0 are the same grade");
});

test("condition: every descriptor sent is a (grader, grade) pair or the single ungraded descriptor", () => {
  const sets = [
    cards(3), cards(3, { grader: "PSA", grade: "10" }), [mk(1, { grader: "PSA", grade: "10" }), mk(2, { grader: "PSA", grade: "9" })],
    [mk(1, { grader: "PSA", grade: "10" }), mk(2, { grader: "BGS", grade: "10" })], [mk(1, { grader: "PSA", grade: "10" }), mk(2)],
  ];
  for (const set of sets) {
    const c = lotCondition(set);
    const names = c.descriptors.map((d) => d.name).sort();
    assert.ok(c.id === "2750" ? names.join() === "27501,27502" : c.id === "4000" && names.join() === "40001", `${c.id} ${names}`);
    const item = buildLotInventoryItem(set);
    assert.equal(item.condition, c.enum);
    assert.equal(item.product.aspects["Graded"][0], c.id === "2750" ? "Yes" : "No");
  }
  const a = lotAspects(cards(2, { grader: "PSA", grade: "10" }));
  assert.deepEqual([a["Professional Grader"], a["Grade"]], [["PSA"], ["10"]]);
});

test("condition: a half-set grade on any member is still refused", () => {
  assert.throws(() => lotCondition([mk(1), mk(2, { grader: "PSA", grade: null })]), (e: unknown) => e instanceof DraftError && e.code === "no_grade");
});

// --- sku, aspects, price split --------------------------------------------------------------------------------

test("lot sku is recognizable, alphanumeric and under 50", () => {
  const sku = lotSku("11111111-2222-3333-4444-555555555555");
  assert.equal(sku, "lot-11111111222233334444555555555555");
  assert.ok(isLotSku(sku) && sku.length <= 50);
  assert.ok(!isLotSku("nfl-1234"));
});

test("aspects: shared fields only, lot size, graded flag", () => {
  const a = lotAspects([mk(1), mk(2, { set_name: "Prizm" })]);
  assert.deepEqual(a["Lot Size"], ["2"]);
  assert.deepEqual(a["Year Manufactured"], ["2026"]);
  assert.ok(!("Set" in a));
  assert.deepEqual(a["Graded"], ["No"]);
});

test("splitPrice: shares add up to the total exactly", () => {
  assert.deepEqual(splitPrice(10000, 4), [2500, 2500, 2500, 2500]);
  assert.deepEqual(splitPrice(10001, 3), [3334, 3334, 3333]);
  for (const [t, n] of [[9999, 7], [1, 3], [123456, 11]] as const) assert.equal(splitPrice(t, n).reduce((a, b) => a + b, 0), t);
  assert.throws(() => splitPrice(100, 0));
  assert.throws(() => splitPrice(10.5, 2));
});

test("sold cascade: one sale row per member, sold status, shares sum to the lot price", () => {
  const c = soldCascade("L1", ["a", "b", "c"], 10000, "2026-12-14");
  assert.equal(c.sales.length, 3);
  assert.equal(c.sales.reduce((s, r) => s + r.price_cents, 0), 10000);
  assert.ok(c.sales.every((r) => r.channel === "ebay" && r.sold_at === "2026-12-14" && r.notes === "lot:L1"));
  assert.deepEqual(c.cardUpdate, { status: "sold" });
});

// --- refusal rules ----------------------------------------------------------------------------------------------

test("lotBlock: only free in-stock cards can join a lot", () => {
  assert.equal(lotBlock(mk(1)), null);
  assert.match(lotBlock(mk(1, { lot_id: "L" }))!, /already in a lot/);
  assert.match(lotBlock(mk(1, { status: "sold" }))!, /in-stock/);
  assert.match(lotBlock(mk(1, { status: "listed" }))!, /in-stock/);
});

test("individualListingBlock refuses a card with a lot", () => {
  assert.equal(individualListingBlock({ lot_id: null }), null);
  assert.match(individualListingBlock({ lot_id: "L" })!, /part of a lot/);
});

// --- payloads ------------------------------------------------------------------------------------------------------

test("payload: one inventory item + one offer in the Lots category", () => {
  const cs = cards(3);
  const item = buildLotInventoryItem(cs);
  assert.ok(item.product.title.length <= 80);
  assert.equal(item.availability.shipToLocationAvailability.quantity, 1);
  const offer = buildLotOffer(cs, "lot-x", 12000);
  assert.equal(offer.categoryId, "261329");
  assert.equal(offer.pricingSummary.price.value, "120.00");
  assert.equal(offer.format, "FIXED_PRICE");
  assert.throws(() => buildLotOffer(cs, "lot-x", 0), (e: unknown) => e instanceof DraftError && e.code === "no_price");
});

// --- orchestration against an in-memory database -------------------------------------------------------------------------

type Row = Record<string, unknown>;

/** A tiny in-memory stand-in for the supabase client: select/insert/update/delete with eq/in/is filters. */
function memDb(seed: Record<string, Row[]>, opts: { failInsert?: string } = {}) {
  const tables: Record<string, Row[]> = { cards: [], lots: [], lot_cards: [], sales: [], listings: [], ebay_tokens: [], ...structuredClone(seed) };
  const db = {
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let op: "select" | "insert" | "update" | "delete" = "select";
      let payload: Row | Row[] = {};
      let wantRows = false;
      const b: Record<string, unknown> = {};
      const run = () => {
        const rows = tables[table];
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        if (op === "insert") {
          if (opts.failInsert === table) return { data: null, error: { message: "insert refused" } };
          for (const r of [payload].flat()) rows.push({ ...r });
          return { data: wantRows ? [payload].flat() : null, error: null };
        }
        if (op === "update") { hit.forEach((r) => Object.assign(r, payload)); return { data: hit.map((r) => ({ ...r })), error: null }; }
        if (op === "delete") { tables[table] = rows.filter((r) => !hit.includes(r)); return { data: null, error: null }; }
        return { data: hit.map((r) => ({ ...r })), error: null };
      };
      b.select = () => ((wantRows = true), b);
      b.insert = (p: Row | Row[]) => ((op = "insert"), (payload = p), b);
      b.update = (p: Row) => ((op = "update"), (payload = p), b);
      b.delete = () => ((op = "delete"), b);
      b.eq = (k: string, v: unknown) => (filters.push((r) => r[k] === v), b);
      b.in = (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), b);
      b.is = (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), b);
      b.maybeSingle = async () => ({ data: run().data?.[0] ?? null, error: null });
      b.single = async () => ({ data: run().data?.[0] ?? null, error: null });
      b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej);
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, tables };
}

const SECRET = "test-key";
const env = { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "sec", EBAY_RUNAME: "ru", EBAY_TOKEN_ENCRYPTION_KEY: SECRET, EBAY_ENV: "sandbox" };
const tokenRow = { user_id: "u1", refresh_token_enc: encrypt("refresh", SECRET) };

type Call = { url: string; method: string; body?: string };
function ebay(calls: Call[], fail?: (url: string, method: string) => Response | null) {
  return async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body as string | undefined });
    const forced = fail?.(url, method);
    if (forced) return forced;
    if (url.includes("/oauth2/token")) return new Response('{"access_token":"at"}', { status: 200 });
    if (url.includes("/inventory_item/")) return new Response(null, { status: method === "DELETE" ? 204 : 204 });
    if (url.endsWith("/publish")) return new Response('{"listingId":"LST-1"}', { status: 200 });
    if (url.endsWith("/offer")) return new Response('{"offerId":"OFFER-9"}', { status: 201 });
    if (url.includes("/offer/")) return new Response(null, { status: 204 });
    return new Response("{}", { status: 404 });
  };
}

const seedCards = (n: number, over: Partial<LotCard> = {}) => cards(n, over).map((c) => ({ ...c, user_id: "u1" }) as Row);
const newId = () => "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

test("createLotDraft: one item, one UNPUBLISHED offer, cards marked in the lot, never publishes", async () => {
  const { db, tables } = memDb({ cards: seedCards(7), ebay_tokens: [tokenRow] });
  const calls: Call[] = [];
  const ids = tables.cards.map((c) => c.id as string);
  const r = await createLotDraft(ids, 25000, "u1", { db, env, fetch: ebay(calls), newId });
  assert.equal(r.offerId, "OFFER-9");
  assert.equal(r.sku, "lot-aaaaaaaabbbbccccddddeeeeeeeeeeee");
  assert.match(r.title, /^Lot of 7: /);
  assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
  assert.equal(calls.filter((c) => c.method === "POST" && c.url.endsWith("/offer")).length, 1);
  assert.ok(!calls.some((c) => /publish/.test(c.url)));
  assert.equal(tables.lots.length, 1);
  assert.equal(tables.lots[0].status, "draft");
  assert.equal(tables.lots[0].price_cents, 25000);
  assert.equal(tables.lots[0].ebay_offer_id, "OFFER-9");
  assert.equal(tables.lot_cards.length, 7);
  assert.ok(tables.cards.every((c) => c.lot_id === newId()));
  assert.ok(tables.cards.every((c) => c.status === "in_stock"), "card status is untouched until the lot sells");
});

test("createLotDraft: a card already in a lot is refused and nothing is written or sent", async () => {
  const seeded = seedCards(3);
  seeded[1].lot_id = "other-lot";
  const { db, tables } = memDb({ cards: seeded, ebay_tokens: [tokenRow] });
  const calls: Call[] = [];
  await assert.rejects(createLotDraft(tables.cards.map((c) => c.id as string), 5000, "u1", { db, env, fetch: ebay(calls), newId }), (e: unknown) => e instanceof DraftError && e.code === "in_lot");
  assert.equal(tables.lots.length, 0);
  assert.equal(calls.filter((c) => !c.url.includes("/oauth2/")).length, 0);
});

test("createLotDraft: sold, listed, missing or too few cards are refused", async () => {
  const { db, tables } = memDb({ cards: [...seedCards(2), { ...seedCards(1)[0], id: "sold-1", status: "sold" }], ebay_tokens: [tokenRow] });
  const f = ebay([]);
  const ids = tables.cards.map((c) => c.id as string);
  await assert.rejects(createLotDraft(ids, 5000, "u1", { db, env, fetch: f, newId }), /cannot go in a lot/);
  await assert.rejects(createLotDraft([ids[0]], 5000, "u1", { db, env, fetch: f, newId }), /at least 2/);
  await assert.rejects(createLotDraft([ids[0], "ghost"], 5000, "u1", { db, env, fetch: f, newId }), /no longer exist/);
  await assert.rejects(createLotDraft(ids.slice(0, 2), 0, "u1", { db, env, fetch: f, newId }), (e: unknown) => e instanceof DraftError && e.code === "no_price");
  assert.equal(tables.lots.length, 0);
});

test("createLotDraft: no eBay connection means nothing is reserved", async () => {
  const { db, tables } = memDb({ cards: seedCards(2) });
  await assert.rejects(createLotDraft(tables.cards.map((c) => c.id as string), 5000, "u1", { db, env, fetch: ebay([]), newId }), (e: unknown) => e instanceof DraftError && e.code === "not_connected");
  assert.equal(tables.lots.length, 0);
  assert.ok(tables.cards.every((c) => !c.lot_id));
});

test("createLotDraft: when eBay refuses, the lot is rolled back and the cards are free again", async () => {
  const { db, tables } = memDb({ cards: seedCards(3), ebay_tokens: [tokenRow] });
  const f = ebay([], (url, method) => (method === "POST" && url.endsWith("/offer") ? new Response(JSON.stringify({ errors: [{ longMessage: "Category is invalid." }] }), { status: 400 }) : null));
  await assert.rejects(createLotDraft(tables.cards.map((c) => c.id as string), 5000, "u1", { db, env, fetch: f, newId, sleep: async () => {} }), /Category is invalid/);
  assert.equal(tables.lots.length, 0);
  assert.equal(tables.lot_cards.length, 0);
  assert.ok(tables.cards.every((c) => !c.lot_id));
});

test("createLotDraft: a failed lot_cards write rolls the reservation back", async () => {
  const { db, tables } = memDb({ cards: seedCards(2), ebay_tokens: [tokenRow] }, { failInsert: "lot_cards" });
  await assert.rejects(createLotDraft(tables.cards.map((c) => c.id as string), 5000, "u1", { db, env, fetch: ebay([]), newId }), (e: unknown) => e instanceof DraftError && e.code === "save_failed");
  assert.equal(tables.lots.length, 0);
  assert.ok(tables.cards.every((c) => !c.lot_id));
});

test("a card in a lot cannot get an individual draft (the single-card path refuses, no eBay call)", async () => {
  const seeded = seedCards(1, { lot_id: "L1" });
  const { db, tables } = memDb({ cards: seeded, ebay_tokens: [tokenRow] });
  const calls: Call[] = [];
  await assert.rejects(createDraft(tables.cards[0].id as string, "u1", { db, env, fetch: ebay(calls) }), (e: unknown) => e instanceof DraftError && e.code === "in_lot");
  assert.equal(calls.filter((c) => !c.url.includes("/oauth2/")).length, 0);
});

// --- sold cascade, publish, cancel ----------------------------------------------------------------------------------------

async function draftedLot(n = 3, price = 10000) {
  const m = memDb({ cards: seedCards(n), ebay_tokens: [tokenRow] });
  await createLotDraft(m.tables.cards.map((c) => c.id as string), price, "u1", { db: m.db, env, fetch: ebay([]), newId });
  return m;
}

test("markLotSold: every member card sold with a sale row, shares add up, lot sold", async () => {
  const { db, tables } = await draftedLot(3, 10001);
  const r = await markLotSold(newId(), { db, today: () => "2026-12-14" });
  assert.deepEqual([r.cards, r.totalCents], [3, 10001]);
  assert.ok(tables.cards.every((c) => c.status === "sold"));
  assert.equal(tables.sales.length, 3);
  assert.equal(tables.sales.reduce((s, x) => s + (x.price_cents as number), 0), 10001);
  assert.ok(tables.sales.every((x) => x.sold_at === "2026-12-14" && x.channel === "ebay"));
  assert.equal(tables.lots[0].status, "sold");
});

test("markLotSold: a price override replaces the list price; a second call is refused (no duplicate sales)", async () => {
  const { db, tables } = await draftedLot(2, 10000);
  await markLotSold(newId(), { db }, { priceCents: 9000 });
  assert.deepEqual(tables.sales.map((s) => s.price_cents), [4500, 4500]);
  await assert.rejects(markLotSold(newId(), { db }), /already marked sold/);
  assert.equal(tables.sales.length, 2);
});

test("markLotSold: re-running after a partial failure does not double the sale rows", async () => {
  const { db, tables } = await draftedLot(3, 9000);
  tables.sales.push({ card_id: tables.cards[0].id, notes: `lot:${newId()}`, price_cents: 3000 }); // first member was already written
  await markLotSold(newId(), { db });
  assert.equal(tables.sales.length, 3);
  assert.ok(tables.cards.every((c) => c.status === "sold"));
});

test("markLotSold: unknown lot and bad price are plain errors", async () => {
  const { db } = await draftedLot(2);
  await assert.rejects(markLotSold("nope", { db }), (e: unknown) => e instanceof DraftError && e.code === "not_found");
  await assert.rejects(markLotSold(newId(), { db }, { priceCents: -5 }), (e: unknown) => e instanceof DraftError && e.code === "no_price");
});

test("publishLot: publishes the lot's offer and marks it listed; a listed lot cannot be published again", async () => {
  const { db, tables } = await draftedLot(2);
  const calls: Call[] = [];
  const r = await publishLot(newId(), "u1", { db, env, fetch: ebay(calls) });
  assert.equal(r.listingId, "LST-1");
  assert.ok(calls.some((c) => c.method === "POST" && c.url.endsWith("/offer/OFFER-9/publish")));
  assert.equal(tables.lots[0].status, "listed");
  await assert.rejects(publishLot(newId(), "u1", { db, env, fetch: ebay([]) }), /already listed/);
});

test("cancelLot: deletes the eBay offer and item, frees the cards; only a draft can be cancelled", async () => {
  const { db, tables } = await draftedLot(2);
  const calls: Call[] = [];
  await cancelLot(newId(), "u1", { db, env, fetch: ebay(calls) });
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/offer/OFFER-9")));
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.includes("/inventory_item/lot-")));
  assert.equal(tables.lots.length, 0);
  assert.ok(tables.cards.every((c) => !c.lot_id));

  const listed = await draftedLot(2);
  await publishLot(newId(), "u1", { db: listed.db, env, fetch: ebay([]) });
  await assert.rejects(cancelLot(newId(), "u1", { db: listed.db, env, fetch: ebay([]) }), /cannot be cancelled/);
});

test("lotMcp: tools are called by name with dollars, cents come back from dollars", async () => {
  const { draftLotViaMcp, markLotSoldViaMcp, callLotTool } = await import("./lotMcp.ts");
  const sent: { name: string; arguments: Record<string, unknown> }[] = [];
  const mk = (payload: unknown): typeof fetch => (async (_u: unknown, init: { body: string }) => {
    sent.push(JSON.parse(init.body).params);
    return new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify(payload) }] } }), { status: 200 });
  }) as unknown as typeof fetch;
  const env = { HARNESS_SCAN_URL: "http://h/mcp", NFL_MCP_TOKEN: "t" };
  const d = await draftLotViaMcp(env, ["a", "b"], 12050, mk({ lot_id: "L", offer_id: "O", sku: "lot-L", title: "T" }));
  assert.equal(d.lotId, "L");
  assert.deepEqual(sent[0], { name: "ebay_draft_lot", arguments: { card_ids: ["a", "b"], price: 120.5 } });
  const s = await markLotSoldViaMcp(env, "L", undefined, mk({ cards: 3, total: "100.00" }));
  assert.equal(s.totalCents, 10000);
  assert.equal(sent[1].name, "ebay_mark_lot_sold");
  await assert.rejects(callLotTool(env, "ebay_publish_lot", {}, mk({ error: "this lot is already sold" })), /already sold/);
  await assert.rejects(callLotTool({}, "x", {}), (e: unknown) => e instanceof DraftError && e.code === "not_configured");
});

// --- Fix 7: lot guards on the app side ---------------------------------------------------------------------------

test("activeListingBlock / lotMemberBlock: plain-words refusals", () => {
  assert.equal(activeListingBlock({ player_names: "A", card_number: "1" }, []), null);
  assert.equal(activeListingBlock({ player_names: "A", card_number: "1" }, [{ status: "ended" }, { status: "sold" }]), null);
  for (const status of ["draft", "active"]) assert.match(activeListingBlock({ player_names: "A", card_number: "1" }, [{ status }])!, /A #1 cannot go in a lot.*has its own eBay draft/);
  assert.equal(lotMemberBlock(null, "draft"), null);
  assert.equal(lotMemberBlock("L", "sold"), null);
  assert.equal(lotMemberBlock("L", null), null);
  for (const st of ["draft", "listed"]) assert.match(lotMemberBlock("L", st)!, /part of a live lot.*Mark the lot sold/);
});

test("createLotDraft: a card with an active individual eBay draft is refused, nothing written or sent", async () => {
  const { db, tables } = memDb({ cards: seedCards(3), ebay_tokens: [tokenRow] });
  const ids = tables.cards.map((c) => c.id as string);
  tables.listings.push({ card_id: ids[1], status: "draft", channel: "ebay" });
  const calls: Call[] = [];
  await assert.rejects(createLotDraft(ids, 5000, "u1", { db, env, fetch: ebay(calls), newId }), (e: unknown) => e instanceof DraftError && e.code === "in_lot" && /Player 2 #102 cannot go in a lot.*has its own eBay draft/.test(e.message));
  assert.equal(tables.lots.length, 0);
  assert.ok(tables.cards.every((c) => !c.lot_id));
  assert.equal(calls.filter((c) => !c.url.includes("/oauth2/")).length, 0);
});

test("createLotDraft: an ended or sold listing row does not block the lot", async () => {
  const { db, tables } = memDb({ cards: seedCards(2), ebay_tokens: [tokenRow] });
  const ids = tables.cards.map((c) => c.id as string);
  tables.listings.push({ card_id: ids[0], status: "ended" }, { card_id: ids[1], status: "sold" });
  const r = await createLotDraft(ids, 5000, "u1", { db, env, fetch: ebay([]), newId });
  assert.equal(r.offerId, "OFFER-9");
});

test("markLotSold: a member that already has a sale row is skipped and reported, not sold twice", async () => {
  const { db, tables } = await draftedLot(3, 9000);
  tables.sales.push({ card_id: tables.cards[0].id, notes: null, price_cents: 1234 }); // sold on its own earlier
  const r = await markLotSold(newId(), { db });
  assert.deepEqual(r.skipped, [tables.cards[0].id]);
  assert.match(r.note ?? "", /1 card\(s\) already had a sale/);
  assert.equal(tables.sales.filter((x) => x.card_id === tables.cards[0].id).length, 1);
  assert.equal(tables.sales.length, 3); // 1 pre-existing + 2 fresh
  assert.equal(r.cards, 3);
});

// --- Fix 8: lotMcp validates the harness reply ---------------------------------------------------------------------------

test("lotMcp: a reply missing lot_id / offer_id / total throws a plain DraftError, never 'undefined' or NaN", async () => {
  const { draftLotViaMcp, markLotSoldViaMcp } = await import("./lotMcp.ts");
  const reply = (payload: unknown): typeof fetch => (async () => new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify(payload) }] } }), { status: 200 })) as unknown as typeof fetch;
  const env = { HARNESS_SCAN_URL: "http://h/mcp", NFL_MCP_TOKEN: "t" };
  const isDraftError = (e: unknown) => e instanceof DraftError && !/undefined|NaN/.test(e.message);
  await assert.rejects(draftLotViaMcp(env, ["a", "b"], 100, reply({ offer_id: "O", sku: "s", title: "t" })), isDraftError);
  await assert.rejects(draftLotViaMcp(env, ["a", "b"], 100, reply({ lot_id: "L", sku: "s", title: "t" })), isDraftError);
  await assert.rejects(markLotSoldViaMcp(env, "L", undefined, reply({ cards: 3 })), isDraftError);
  await assert.rejects(markLotSoldViaMcp(env, "L", undefined, reply({ total: "100.00" })), isDraftError);
  const ok = await markLotSoldViaMcp(env, "L", undefined, reply({ cards: 3, total: 100, note: "1 card(s) skipped" }));
  assert.deepEqual([ok.cards, ok.totalCents, ok.note], [3, 10000, "1 card(s) skipped"]);
});
