// The MCP route end to end (auth, JSON-RPC batches, body cap, rate limit), with Supabase faked at the network edge.
import { afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { authHandler, loadRoute, post, SB, SB_ENV, stubFetch, useEnv } from "./routeHarness.ts";
import { MAX_BATCH, MAX_BODY_BYTES, RATE_LIMIT, resetMcpRateLimit } from "./mcpGuard.ts";

type Route = { POST: (r: Request) => Promise<Response>; GET: (r: Request) => Response; DELETE: (r: Request) => Response };
let route: Route;
let net: ReturnType<typeof stubFetch> | undefined;

before(async () => {
  useEnv(SB_ENV);
  route = await loadRoute<Route>("app/api/mcp/route.ts");
});
afterEach(() => {
  net?.restore();
  net = undefined;
  resetMcpRateLimit();
});

const URL_ = "https://app.test/api/mcp";
const authed = { authorization: "Bearer good-token" };
const ping = (id: number) => ({ jsonrpc: "2.0", id, method: "ping" });
const withNet = (...extra: Parameters<typeof stubFetch>) => (net = stubFetch(...extra, authHandler));

test("no bearer token: 401 with the resource-metadata challenge, and Supabase is never called", async () => {
  withNet();
  const res = await route.POST(post(URL_, ping(1)));
  assert.equal(res.status, 401);
  assert.match(res.headers.get("www-authenticate")!, /^Bearer resource_metadata="https:\/\/app\.test\/\.well-known\/oauth-protected-resource"$/);
  assert.equal(net!.calls.length, 0);
});

test("a token Supabase rejects: 401 invalid_token", async () => {
  withNet();
  const res = await route.POST(post(URL_, ping(1), { authorization: "Bearer stale" }));
  assert.equal(res.status, 401);
  assert.match(res.headers.get("www-authenticate")!, /error="invalid_token"/);
  assert.equal((await res.json()).error, "unauthorized");
});

test("Origin: the request's own origin passes", async () => {
  withNet();
  const res = await route.POST(post(URL_, ping(1), { ...authed, origin: "https://app.test" }));
  assert.equal(res.status, 200);
});

test("Origin: a cross-origin request is 403 before auth, and Supabase is never called", async () => {
  withNet();
  const res = await route.POST(post(URL_, ping(1), { ...authed, origin: "https://evil.test" }));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "forbidden");
  assert.equal(net!.calls.length, 0);
});

test("Origin: the same host on another scheme or port is cross-origin", async () => {
  withNet();
  for (const origin of ["http://app.test", "https://app.test:8443", "null"]) {
    assert.equal((await route.POST(post(URL_, ping(1), { ...authed, origin }))).status, 403, origin);
  }
});

test("Origin: no Origin header (curl, server-to-server) passes", async () => {
  withNet();
  assert.equal((await route.POST(post(URL_, ping(1), authed))).status, 200);
});

test("a non-bearer Authorization header is treated as no token", async () => {
  withNet();
  assert.equal((await route.POST(post(URL_, ping(1), { authorization: "Basic abc" }))).status, 401);
});

test("an unauthenticated caller's body is never read", async () => {
  withNet();
  const req = post(URL_, ping(1));
  assert.equal((await route.POST(req)).status, 401);
  assert.equal(req.bodyUsed, false);
});

test("signed in: ping and initialize answer with the request id", async () => {
  withNet();
  const res = await route.POST(post(URL_, ping(7), authed));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { jsonrpc: "2.0", id: 7, result: {} });
  const init = await (await route.POST(post(URL_, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, authed))).json();
  assert.equal(init.result.protocolVersion, "2025-03-26");
});

test("malformed JSON is a -32700 parse error", async () => {
  withNet();
  const res = await route.POST(post(URL_, "{nope", authed));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, -32700);
});

test("a notification alone gets 202 and no body", async () => {
  withNet();
  const res = await route.POST(post(URL_, { jsonrpc: "2.0", method: "notifications/initialized" }, authed));
  assert.equal(res.status, 202);
  assert.equal(await res.text(), "");
});

test("batch: one reply per request, none for notifications, a bad element is an Invalid request entry", async () => {
  withNet();
  const batch = [ping(1), { jsonrpc: "2.0", method: "notifications/initialized" }, ping(2), 42];
  const res = await route.POST(post(URL_, batch, authed));
  assert.equal(res.status, 200);
  const replies = await res.json();
  assert.equal(replies.length, 3);
  assert.deepEqual(replies.slice(0, 2).map((r: { id: number }) => r.id), [1, 2]);
  assert.equal(replies[2].error.code, -32600);
});

test("batch of only notifications: 202", async () => {
  withNet();
  const note = { jsonrpc: "2.0", method: "notifications/initialized" };
  assert.equal((await route.POST(post(URL_, [note, note], authed))).status, 202);
});

test("empty batch is -32600", async () => {
  withNet();
  const res = await route.POST(post(URL_, [], authed));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, -32600);
});

test(`batch of exactly ${MAX_BATCH} is answered in full`, async () => {
  withNet();
  const res = await route.POST(post(URL_, Array.from({ length: MAX_BATCH }, (_, i) => ping(i)), authed));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).length, MAX_BATCH);
});

test(`batch of ${MAX_BATCH + 1} is rejected with -32600, never silently cut to ${MAX_BATCH}`, async () => {
  withNet();
  const res = await route.POST(post(URL_, Array.from({ length: MAX_BATCH + 1 }, (_, i) => ping(i)), authed));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error.code, -32600);
  assert.match(body.error.message, /at most 20/);
});

test("a body over the cap is 413, by its declared length and by its real size", async () => {
  withNet();
  const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(MAX_BODY_BYTES) } });
  const declared = await route.POST(post(URL_, big, authed));
  assert.equal(declared.status, 413);
  // no content-length (chunked): the bytes are counted as they stream in
  const chunk = new TextEncoder().encode(big);
  const body = new ReadableStream({ start(c) { c.enqueue(chunk.slice(0, 1000)); c.enqueue(chunk.slice(1000)); c.close(); } });
  const streamed = await route.POST(new Request(URL_, { method: "POST", headers: { "content-type": "application/json", ...authed }, body, duplex: "half" } as RequestInit));
  assert.equal(streamed.status, 413);
  assert.equal((await streamed.json()).error.code, -32600);
});

test(`rate limit: request ${RATE_LIMIT + 1} within a minute is 429 with retry-after; another user is unaffected`, async () => {
  withNet((url, init) => {
    if (url.origin === SB && url.pathname === "/auth/v1/user" && new Headers(init?.headers).get("authorization") === "Bearer other-token") {
      return Response.json({ id: "U2", aud: "authenticated" });
    }
  });
  const realNow = Date.now;
  Date.now = () => 1_000_000;
  try {
    for (let i = 0; i < RATE_LIMIT; i++) assert.equal((await route.POST(post(URL_, ping(i), authed))).status, 200);
    const limited = await route.POST(post(URL_, ping(0), authed));
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.equal((await route.POST(post(URL_, ping(0), { authorization: "Bearer other-token" }))).status, 200);
    Date.now = () => 1_000_000 + 61_000;
    assert.equal((await route.POST(post(URL_, ping(0), authed))).status, 200, "the window slides");
  } finally {
    Date.now = realNow;
  }
});

test("tools/call runs as the caller: the Supabase query carries the caller's own token", async () => {
  let seen: string | null = null;
  withNet((url, init) => {
    if (url.pathname === "/rest/v1/cards") {
      seen = new Headers(init?.headers).get("authorization");
      return Response.json([{ id: "c1", player_names: "A", card_number: "1", comp_cents: 1250 }], { headers: { "content-range": "0-0/1" } });
    }
  });
  const res = await route.POST(post(URL_, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_cards", arguments: { query: "A" } } }, authed));
  const out = (await res.json()).result.structuredContent;
  assert.equal(seen, "Bearer good-token");
  assert.equal(out.cards[0].comp, 12.5);
});

test("GET and DELETE are 405 (no stream, no sessions)", () => {
  assert.equal(route.GET(new Request(URL_)).status, 405);
  assert.equal(route.DELETE(new Request(URL_, { method: "DELETE" })).status, 405);
});

test("the server without Supabase settings says so (500), not 401", async () => {
  const saved = { ...process.env };
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  try {
    const fresh = await loadRoute<Route>("app/api/mcp/route.ts?unconfigured");
    assert.equal((await fresh.POST(post(URL_, ping(1), authed))).status, 500);
  } finally {
    Object.assign(process.env, saved);
  }
});
