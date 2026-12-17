import { test } from "node:test";
import assert from "node:assert/strict";
import { harnessMcpUrl } from "./harnessUrl.ts";
import { callHarnessTool, harnessFeedbackFromEnv, harnessScanFromEnv } from "./scanHandler.ts";
import { callLotTool } from "./lotMcp.ts";
import { runSalesSync } from "./salesSync.ts";

test("harnessMcpUrl accepts a base URL, with or without a trailing slash", () => {
  assert.equal(harnessMcpUrl("https://h.example/cc"), "https://h.example/cc/mcp");
  assert.equal(harnessMcpUrl("https://h.example/cc/"), "https://h.example/cc/mcp");
  assert.equal(harnessMcpUrl("https://h.example"), "https://h.example/mcp");
});

test("harnessMcpUrl accepts the full /mcp endpoint, with or without a trailing slash, and never appends twice", () => {
  assert.equal(harnessMcpUrl("https://h.example/cc/mcp"), "https://h.example/cc/mcp");
  assert.equal(harnessMcpUrl("https://h.example/cc/mcp/"), "https://h.example/cc/mcp");
  assert.equal(harnessMcpUrl(harnessMcpUrl("https://h.example/cc")), "https://h.example/cc/mcp");
});

type Call = { url: string; init: RequestInit };
const rpcReply = (obj: unknown = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(obj) }] } });
const spy = () => {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return new Response(rpcReply()); }) as unknown as typeof fetch;
  return { calls, f };
};
const accept = (c: Call) => (c.init.headers as Record<string, string>).accept;

// every harness caller, driven through a spy fetch; swallow reply-shape errors, only the request matters
const callers: [string, (env: Record<string, string>, f: typeof fetch) => Promise<unknown>][] = [
  ["callHarnessTool", (env, f) => callHarnessTool(env, f, "pair_sheets", {})],
  ["scan_feedback", (env, f) => harnessFeedbackFromEnv(env, f)({}, {})],
  ["scan_sheet", (env, f) => harnessScanFromEnv(env, f)(Buffer.from("x"), "image/jpeg")],
  ["lotMcp", (env, f) => callLotTool(env, "ebay_draft_lot", {}, f)],
  ["salesSync", (env, f) => runSalesSync(true, { env, seller: "s", fetch: f })],
];

for (const value of ["https://h.example/cc/mcp", "https://h.example/cc/mcp/", "https://h.example/cc", "https://h.example/cc/"]) {
  test(`all harness callers hit the same URL for HARNESS_SCAN_URL=${value}`, async () => {
    const env = { HARNESS_SCAN_URL: value, NFL_MCP_TOKEN: "tok" };
    const urls: string[] = [];
    for (const [name, run] of callers) {
      const { calls, f } = spy();
      await run(env, f).catch(() => {});
      assert.equal(calls.length, 1, name);
      urls.push(calls[0].url);
      assert.equal(accept(calls[0]), "application/json, text/event-stream", `${name} accept header`);
    }
    assert.deepEqual(urls, urls.map(() => "https://h.example/cc/mcp"));
  });
}

test("the card-photos route hits the same URL, with the accept header", async () => {
  const saved = { fetch: globalThis.fetch, env: { ...process.env } };
  const calls: Call[] = [];
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://sb.example", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "k", HARNESS_SCAN_URL: "https://h.example/cc/", NFL_MCP_TOKEN: "tok" });
  globalThis.fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const u = String(url instanceof Request ? url.url : url);
    if (u.startsWith("https://sb.example")) return Response.json({ id: "00000000-0000-0000-0000-000000000001", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });
    calls.push({ url: u, init });
    return new Response(rpcReply());
  }) as typeof fetch;
  try {
    const { POST } = await import("../app/api/card-photos/route.ts");
    const res = await POST(new Request("http://app/api/card-photos", {
      method: "POST", headers: { authorization: "Bearer t" },
      body: JSON.stringify({ cardId: "00000000-0000-0000-0000-000000000002", side: "front", image_b64: "AAAA" }),
    }));
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://h.example/cc/mcp");
    assert.equal(accept(calls[0]), "application/json, text/event-stream");
  } finally {
    globalThis.fetch = saved.fetch;
    for (const k of Object.keys(process.env)) if (!(k in saved.env)) delete process.env[k];
    Object.assign(process.env, saved.env);
  }
});

test("callHarnessTool sends the accept header and the bearer token", async () => {
  const { calls, f } = spy();
  await callHarnessTool({ HARNESS_SCAN_URL: "https://h.example/cc/mcp", NFL_MCP_TOKEN: "tok" }, f, "read_pair", {});
  const h = calls[0].init.headers as Record<string, string>;
  assert.equal(h.accept, "application/json, text/event-stream");
  assert.equal(h.authorization, "Bearer tok");
});
