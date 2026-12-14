import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { attachTitles, draftOffersViaMcp, draftListings, resolveSeller } from "./ebayDraftsView.ts";
import { DraftError } from "./ebayDraft.ts";

const ENV = { HARNESS_SCAN_URL: "https://harness.test", EBAY_MCP_TOKEN: "ebay-secret" };

type DbOpts = { username?: string | null; listings?: { external_id: string; title: string | null }[] };

/** The two queries the route runs as the user (ebay_tokens row, draft listings rows). */
function fakeDb(opts: DbOpts) {
  return {
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "not", "is"]) b[m] = () => b;
      if (table === "ebay_tokens") {
        b.limit = () => Promise.resolve({ data: opts.username === undefined ? null : [{ ebay_username: opts.username }], error: null });
      } else if (table === "listings") {
        b.limit = () => Promise.resolve({ data: opts.listings ?? [], error: null });
      }
      return b;
    },
  } as unknown as SupabaseClient;
}

const harness = (offers: unknown, total?: number, note?: string) =>
  async (url: string, init?: RequestInit) => {
    if (url !== "https://harness.test/ebay/mcp") return new Response("no route", { status: 404 });
    const body = JSON.parse(String(init?.body));
    const args = body?.params?.arguments;
    const result = {
      content: [{ text: JSON.stringify(note ? { total, offers, note } : { total, offers }) }],
    };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200, headers: { "content-type": "application/json" }, ...(args ? {} : {}) });
  };

// --- seller resolution (the multi-user rule: only the caller's own row) -------------------------

test("resolveSeller: the caller's own ebay_username", async () => {
  const seller = await resolveSeller(fakeDb({ username: "DennisCards" }) as SupabaseClient, "u1");
  assert.equal(seller, "DennisCards");
});

test("resolveSeller: a blank username or no token row is 'not connected', never the default seller", async () => {
  assert.equal(await resolveSeller(fakeDb({ username: null }) as SupabaseClient, "u1"), null);
  assert.equal(await resolveSeller(fakeDb({ username: "  " }) as SupabaseClient, "u1"), null);
  assert.equal(await resolveSeller(fakeDb({}) as SupabaseClient, "u1"), null);
});

// --- the eBay MCP call --------------------------------------------------------------------------

test("draftOffersViaMcp: JSON-RPC tools/call with the seller, funnel path, bearer EBAY_MCP_TOKEN", async () => {
  const calls: { url: string; headers: Record<string, string>; body: { params?: { name?: string; arguments?: unknown }; method?: string } }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    return harness([], 0)(url, init);
  };
  const r = await draftOffersViaMcp(ENV, "DennisCards", f);
  assert.deepEqual(r, { total: 0, offers: [] });
  const c = calls[0];
  assert.equal(c.url, "https://harness.test/ebay/mcp");
  assert.ok(c.headers.authorization.startsWith("Bearer "));
  assert.equal(c.headers.authorization.slice(7), "ebay-secret");
  assert.deepEqual(c.body.params, { name: "ebay_offers", arguments: { seller: "DennisCards" } });
  assert.equal(c.body.method, "tools/call");
});

test("draftOffersViaMcp: the offer list maps to the app's plain shape", async () => {
  const r = await draftOffersViaMcp(ENV, "s", harness([
    { offer_id: "O1", sku: "SKU1", status: "UNPUBLISHED", price: "45.00", currency: "USD", marketplace: "EBAY_US" },
    { offer_id: "O2", status: "DRAFT", price: null },
  ], 2));
  assert.equal(r.total, 2);
  assert.deepEqual(r.offers, [
    { offer_id: "O1", sku: "SKU1", status: "UNPUBLISHED", price: "45.00", currency: "USD" },
    { offer_id: "O2", sku: null, status: "DRAFT", price: null, currency: null },
  ]);
});

test("draftOffersViaMcp: no drafts yet is an honest empty state", async () => {
  const r = await draftOffersViaMcp(ENV, "s", harness([], 0, "the seller has no inventory items yet"));
  assert.deepEqual(r, { total: 0, offers: [] });
});

test("draftOffersViaMcp: missing EBAY_MCP_TOKEN or HARNESS_SCAN_URL is not_configured", async () => {
  await assert.rejects(draftOffersViaMcp({}, "s"), (e: unknown) => e instanceof DraftError && e.code === "not_configured");
  await assert.rejects(draftOffersViaMcp({ HARNESS_SCAN_URL: "https://h" }, "s"), (e: unknown) => e instanceof DraftError && e.code === "not_configured");
  await assert.rejects(draftOffersViaMcp({ EBAY_MCP_TOKEN: "t" }, "s"), (e: unknown) => e instanceof DraftError && e.code === "not_configured");
});

test("draftOffersViaMcp: a JSON-RPC error, a bad status or unreadable body is an ebay_error in plain words", async () => {
  const rpcError = async () =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "no token" } }), { status: 200 });
  await assert.rejects(draftOffersViaMcp(ENV, "s", rpcError), (e: unknown) => e instanceof DraftError && e.code === "ebay_error" && /no token/.test((e as Error).message));
  await assert.rejects(draftOffersViaMcp(ENV, "s", async () => new Response("down", { status: 502 })), (e: unknown) => e instanceof DraftError && /answered 502/.test((e as Error).message));
  await assert.rejects(draftOffersViaMcp(ENV, "s", async () => new Response("<html>oops</html>")), (e: unknown) => e instanceof DraftError && /unreadable/.test((e as Error).message));
  await assert.rejects(draftOffersViaMcp(ENV, "s", async () => Promise.reject(new Error("boom"))), (e: unknown) => e instanceof DraftError && e.code === "ebay_error" && /did not answer/.test((e as Error).message));
});

// --- titles: the drafts this app saved give the offer its name -----------------------------------

test("attachTitles: the listing title wins, an unknown offer falls back to null", () => {
  const titled = attachTitles(
    [{ offer_id: "O1", sku: "S1", status: "UNPUBLISHED", price: "45.00", currency: "USD" }, { offer_id: "OX", sku: null, status: "DRAFT", price: null, currency: null }],
    [{ external_id: "O1", title: "2026 Topps Chrome Caleb Williams" }],
  );
  assert.equal(titled[0].title, "2026 Topps Chrome Caleb Williams");
  assert.equal(titled[1].title, null);
});

test("draftListings: reads this app's draft listings (external_id, title)", async () => {
  const rows = await draftListings(fakeDb({ listings: [{ external_id: "O1", title: "T" }] }) as SupabaseClient);
  assert.deepEqual(rows, [{ external_id: "O1", title: "T" }]);
});
