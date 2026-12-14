import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSyncReply, runSalesSync } from "./salesSync.ts";

const reply = {
  dry_run: false, earliest_sold_at: "2026-09-20", latest_sold_at: "2026-12-13",
  counts: { updated: 2, created: 1, already_imported: 5, review: 1, skipped: 0 },
  review: [{ item_id: "9", title: "Some card", price: 12.5, sold_at: "2026-12-06", reason: "title match below the confidence threshold" }],
  created: [{ item_id: "8", title: "New", price: 3, sold_at: "2026-12-05", card_id: "abc" }],
  updated: [],
};
const rpc = (obj: unknown) => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(obj) }] } });
const env = { HARNESS_SCAN_URL: "https://h.example/mcp", NFL_MCP_TOKEN: "tok" };

test("parseSyncReply reads counts and lines", () => {
  const r = parseSyncReply(reply);
  assert.equal(r.counts.created, 1);
  assert.equal(r.review[0].reason, "title match below the confidence threshold");
  assert.equal(r.dryRun, false);
});

test("parseSyncReply surfaces an error reply and refuses junk", () => {
  assert.throws(() => parseSyncReply({ error: "bad token" }), /bad token/);
  assert.throws(() => parseSyncReply(null), /unreadable/);
});

test("runSalesSync posts the tool call with dry_run and the bearer token", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const f = (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(rpc(reply)); }) as unknown as typeof fetch;
  const r = await runSalesSync(true, { env, seller: "daiberd", fetch: f });
  assert.equal(r.counts.updated, 2);
  const body = JSON.parse(String(seen!.init.body));
  assert.equal(body.params.name, "ebay_import_sales");
  assert.equal(body.params.arguments.dry_run, true);
  assert.equal(body.params.arguments.seller, "daiberd");
  assert.equal((seen!.init.headers as Record<string, string>).authorization, "Bearer tok");
});

test("runSalesSync fails readably: missing env, HTTP error, tool error", async () => {
  await assert.rejects(runSalesSync(true, { env: {}, seller: "daiberd" }), /not set/);
  const f500 = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
  await assert.rejects(runSalesSync(true, { env, seller: "daiberd", fetch: f500 }), /500/);
  const ferr = (async () => new Response(rpc({ error: "no eBay OAuth grant stored" }))) as unknown as typeof fetch;
  await assert.rejects(runSalesSync(false, { env, seller: "daiberd", fetch: ferr }), /no eBay OAuth grant/);
});

test("runSalesSync refuses to run without a bound seller", async () => {
  await assert.rejects(runSalesSync(true, { env, seller: "" }), /No eBay seller/);
});

test("runSalesSync reads the reply past SSE progress events", async () => {
  const progress = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "notifications/progress", params: {} });
  const body = `event: message\ndata: ${progress}\n\nevent: message\ndata: ${rpc(reply)}\n`;
  const f = (async () => new Response(body, { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
  const r = await runSalesSync(true, { env, seller: "daiberd", fetch: f });
  assert.equal(r.counts.created, 1);
});

test("parseSyncReply: a reply without dry_run is refused, never treated as a dry run", () => {
  const { dry_run: _d, ...noFlag } = reply;
  assert.throws(() => parseSyncReply(noFlag), /dry run/);
  assert.equal(parseSyncReply({ ...reply, dry_run: true }).dryRun, true);
  assert.equal(parseSyncReply({ ...reply, dry_run: false }).dryRun, false);
});

test("runSalesSync: an SSE stream takes only the reply to OUR request id", async () => {
  const progress = JSON.stringify({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: JSON.stringify({ dry_run: true, counts: { created: 99 } }) }] } });
  const ours = rpc(reply);
  const sse = `data: ${ours}\n\ndata: ${progress}\n\n`; // a later result-shaped line for ANOTHER id must not win
  const f = (async () => new Response(sse, { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
  const r = await runSalesSync(false, { env, seller: "daiberd", fetch: f });
  assert.equal(r.counts.created, 1);
  assert.equal(r.dryRun, false);
  const onlyOthers = (async () => new Response(`data: ${progress}\n\n`)) as unknown as typeof fetch;
  await assert.rejects(runSalesSync(false, { env, seller: "daiberd", fetch: onlyOthers }), /unreadable/);
});
