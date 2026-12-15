import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DraftError, createDraft } from "./ebayDraft.ts";
import { activeListingBlock, lotMemberBlock } from "./lotGuard.ts";
import { encrypt } from "./ebayAuth.ts";
import { cancelLot } from "./lotDraft.ts";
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
    assert.equal(lotAspects(set)["Graded"][0], c.id === "2750" ? "Yes" : "No");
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

test("a card in a lot cannot get an individual draft (the single-card path refuses, no eBay call)", async () => {
  const seeded = seedCards(1, { lot_id: "L1" });
  const { db, tables } = memDb({ cards: seeded, ebay_tokens: [tokenRow] });
  const calls: Call[] = [];
  await assert.rejects(createDraft(tables.cards[0].id as string, "u1", { db, env, fetch: ebay(calls) }), (e: unknown) => e instanceof DraftError && e.code === "in_lot");
  assert.equal(calls.filter((c) => !c.url.includes("/oauth2/")).length, 0);
});

// --- sold cascade, publish, cancel ----------------------------------------------------------------------------------------

const LOT = newId();
/** A draft lot that already exists on eBay (offer OFFER-9): the harness MCP creates lots, the app only cancels them. */
function draftedLot(n = 3, price = 10000, status: "draft" | "listed" = "draft") {
  const seeded = seedCards(n).map((c) => ({ ...c, lot_id: LOT }) as Row);
  return memDb({
    cards: seeded, ebay_tokens: [tokenRow],
    lots: [{ id: LOT, user_id: "u1", title: "Lot", description: "", price_cents: price, status, ebay_sku: "lot-aaaaaaaabbbbccccddddeeeeeeeeeeee", ebay_offer_id: "OFFER-9", ebay_item_id: null }],
    lot_cards: seeded.map((c) => ({ lot_id: LOT, card_id: c.id, user_id: "u1" })),
  });
}

test("cancelLot: deletes the eBay offer and item, frees the cards; only a draft can be cancelled", async () => {
  const { db, tables } = draftedLot(2);
  const calls: Call[] = [];
  await cancelLot(newId(), "u1", { db, env, fetch: ebay(calls) });
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/offer/OFFER-9")));
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.includes("/inventory_item/lot-")));
  assert.equal(tables.lots.length, 0);
  assert.ok(tables.cards.every((c) => !c.lot_id));

  const listed = draftedLot(2, 10000, "listed");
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
