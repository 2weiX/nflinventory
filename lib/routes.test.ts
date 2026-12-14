// Route-level tests (#46): the app/api handlers called with real Request objects, the network faked at
// globalThis.fetch (Supabase auth/REST and eBay). Run through lib/alias-register.mjs so "@/..." resolves.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { makeState, NONCE_COOKIE } from "./ebayAuth.ts";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "pk_test";
const SECRET = "test-encryption-secret-0123456789abcdef";

const realFetch = globalThis.fetch;
type Handler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response> | undefined;
let handlers: Handler[] = [];
const seen: string[] = [];
const j = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Supabase auth: a bearer token "tok-<id>" is the user <id>; "bad" is rejected. */
const supabaseAuth: Handler = (url, init) => {
  if (url.origin !== "http://supabase.test" || url.pathname !== "/auth/v1/user") return undefined;
  const t = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
  return t.startsWith("tok-") ? j({ id: t.slice(4), aud: "authenticated", email: `${t}@x.test` }) : j({ message: "invalid JWT" }, 401);
};

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    seen.push(`${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
    for (const h of [...handlers, supabaseAuth]) {
      const r = await h(url, init);
      if (r) return r;
    }
    return j({ message: `unexpected fetch ${url}` }, 599);
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => { handlers = []; seen.length = 0; });

const post = (url: string, body: BodyInit | null, headers: Record<string, string> = {}, extra: RequestInit = {}) =>
  new Request(url, { method: "POST", body, headers, ...extra });
const bearer = (id = "u1") => ({ authorization: `Bearer tok-${id}` });

// ---- MCP endpoint ------------------------------------------------------------------------------

const MCP = "https://app.test/api/mcp";
const rpc = (method: string, id: number | null = 1, params?: unknown) => ({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });

test("mcp route: no bearer is 401 with the resource-metadata challenge", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  const r = await POST(post(MCP, JSON.stringify(rpc("tools/list")), { "content-type": "application/json" }));
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/app\.test\/\.well-known\/oauth-protected-resource"/);
});

test("mcp route: a rejected token is 401 invalid_token", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  const r = await POST(post(MCP, JSON.stringify(rpc("tools/list")), { authorization: "Bearer bad" }));
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate") ?? "", /invalid_token/);
});

test("mcp route: a foreign Origin is 403 before anything else", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  const r = await POST(post(MCP, JSON.stringify(rpc("tools/list")), { ...bearer(), origin: "https://evil.example" }));
  assert.equal(r.status, 403);
  assert.equal(seen.length, 0, "no Supabase call was made");
});

test("mcp route: tools/list works with a valid token", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  const r = await POST(post(MCP, JSON.stringify(rpc("tools/list")), bearer("list")));
  assert.equal(r.status, 200);
  const body = (await r.json()) as { result: { tools: { name: string }[] } };
  assert.ok(body.result.tools.some((t) => t.name === "search_cards"));
});

test("mcp route: a batch over 20 is rejected with -32600, not truncated", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  const batch = Array.from({ length: 21 }, (_, i) => rpc("ping", i + 1));
  const r = await POST(post(MCP, JSON.stringify(batch), bearer("batch")));
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { error: { code: number } }).error.code, -32600);
  const ok = await POST(post(MCP, JSON.stringify(batch.slice(0, 20)), bearer("batch")));
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as unknown[]).length, 20);
});

test("mcp route: Content-Length over the cap is 413", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  const r = await POST(post(MCP, "{}", { ...bearer(), "content-length": String(9 * 1024 * 1024) }));
  assert.equal(r.status, 413);
});

test("mcp route: 256 KB is the cap for everything except a scan_card photo", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  const big = "A".repeat(300 * 1024);
  const other = await POST(post(MCP, JSON.stringify(rpc("tools/call", 1, { name: "add_card", arguments: { notes: big } })), bearer("cap")));
  assert.equal(other.status, 413);
  const scan = await POST(post(MCP, JSON.stringify(rpc("tools/call", 1, { name: "scan_card", arguments: { image_base64: big, media_type: "image/jpeg" } })), bearer("cap")));
  assert.equal(scan.status, 200); // past the size gate: the tool itself answers (here with a tool error, no provider key)
  assert.equal(((await scan.json()) as { result: { isError?: boolean } }).result.isError, true);
});

test("mcp route: a chunked multi-byte body over 256 KB (fewer than 256K characters) is 413", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  const euro = new TextEncoder().encode(`{"x":"${"€".repeat(100_000)}"}`); // ~100k characters, ~300k bytes
  assert.ok(euro.byteLength > 256 * 1024 && euro.byteLength / 3 < 256 * 1024);
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < euro.byteLength; i += 16_384) c.enqueue(euro.slice(i, i + 16_384));
      c.close();
    },
  });
  const r = await POST(post(MCP, stream, bearer("chunked"), { duplex: "half" } as RequestInit));
  assert.equal(r.status, 413);
});

test("mcp route: unparseable JSON is a -32700 parse error", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  const r = await POST(post(MCP, "{nope", bearer("parse")));
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { error: { code: number } }).error.code, -32700);
});

test("mcp route: the 121st request in a minute is 429, per user", async () => {
  const { POST } = await import("../app/api/mcp/route.ts");
  let last = 200;
  for (let i = 0; i < 121; i++) last = (await POST(post(MCP, JSON.stringify(rpc("ping")), bearer("busy")))).status;
  assert.equal(last, 429);
  assert.equal((await POST(post(MCP, JSON.stringify(rpc("ping")), bearer("quiet")))).status, 200);
});

// ---- eBay account deletion ---------------------------------------------------------------------

test("account-deletion POST: a missing or bad signature is 412 and nothing is erased", async () => {
  const { POST } = await import("../app/api/ebay/account-deletion/route.ts");
  const body = JSON.stringify({ notification: { data: { userId: "x", username: "y" } } });
  assert.equal((await POST(post("https://app.test/api/ebay/account-deletion", body))).status, 412); // eBay unconfigured
  Object.assign(process.env, { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "sec", EBAY_RUNAME: "ru" });
  try {
    const r = await POST(post("https://app.test/api/ebay/account-deletion", body, { "x-ebay-signature": "not-base64-json" }));
    assert.equal(r.status, 412);
    assert.deepEqual(await r.json(), { error: "bad_signature" });
    assert.ok(!seen.some((s) => s.includes("/rest/v1/")), "no database call");
  } finally {
    for (const k of ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "EBAY_RUNAME"]) delete process.env[k];
  }
});

test("account-deletion GET: challenge needs the code and the verification token", async () => {
  const { GET } = await import("../app/api/ebay/account-deletion/route.ts");
  assert.equal((await GET(new Request("https://app.test/api/ebay/account-deletion"))).status, 400);
  delete process.env.EBAY_VERIFICATION_TOKEN;
  assert.equal((await GET(new Request("https://app.test/api/ebay/account-deletion?challenge_code=abc"))).status, 503);
  process.env.EBAY_VERIFICATION_TOKEN = "t".repeat(40);
  try {
    const r = await GET(new Request("https://app.test/api/ebay/account-deletion?challenge_code=abc"));
    assert.equal(r.status, 200);
    assert.match(((await r.json()) as { challengeResponse: string }).challengeResponse, /^[0-9a-f]{64}$/);
  } finally {
    delete process.env.EBAY_VERIFICATION_TOKEN;
  }
});

// ---- eBay draft --------------------------------------------------------------------------------

test("draft route: 401 signed out, 400 without card_id, 503 when eBay is not configured", async () => {
  const { POST } = await import("../app/api/ebay/draft/route.ts");
  const url = "https://app.test/api/ebay/draft";
  assert.equal((await POST(post(url, JSON.stringify({ card_id: "c" })))).status, 401);
  assert.equal((await POST(post(url, JSON.stringify({}), bearer()))).status, 400);
  assert.equal((await POST(post(url, "not json", bearer()))).status, 400);
  const r = await POST(post(url, JSON.stringify({ card_id: "c" }), bearer()));
  assert.equal(r.status, 503);
  assert.equal(((await r.json()) as { error: string }).error, "not_configured");
});

// ---- eBay OAuth callback -----------------------------------------------------------------------

const CB = "https://app.test/api/ebay/auth/callback";
function ebayEnv(on: boolean) {
  for (const [k, v] of Object.entries({ EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "sec", EBAY_RUNAME: "ru", EBAY_TOKEN_ENCRYPTION_KEY: SECRET })) {
    if (on) process.env[k] = v;
    else delete process.env[k];
  }
}
const cbReq = (state: string, extra = "", cookie?: string) =>
  new Request(`${CB}?state=${encodeURIComponent(state)}${extra}`, { headers: cookie ? { cookie: `${NONCE_COOKIE}=${cookie}` } : {} });
const location = (r: Response) => new URL(r.headers.get("location") ?? "http://none");

test("ebay callback: garbage state redirects home with ebay=error", async () => {
  ebayEnv(true);
  try {
    const { GET } = await import("../app/api/ebay/auth/callback/route.ts");
    const r = await GET(cbReq("garbage", "&code=c"));
    assert.equal(location(r).searchParams.get("ebay"), "error");
  } finally { ebayEnv(false); }
});

test("ebay callback: a nonce cookie that does not match the state is 401 and the code is never exchanged", async () => {
  ebayEnv(true);
  try {
    const { GET } = await import("../app/api/ebay/auth/callback/route.ts");
    const state = makeState("tok-u1", "/ebay", SECRET, Date.now(), "nonce-1");
    assert.equal((await GET(cbReq(state, "&code=c", "other"))).status, 401);
    assert.equal((await GET(cbReq(state, "&code=c"))).status, 401); // no cookie at all
    assert.ok(!seen.some((s) => s.includes("oauth2/token")));
  } finally { ebayEnv(false); }
});

test("ebay callback: expired state is rejected; declined and expired-session paths redirect with their reason", async () => {
  ebayEnv(true);
  try {
    const { GET } = await import("../app/api/ebay/auth/callback/route.ts");
    const old = makeState("tok-u1", "/ebay", SECRET, Date.now() - 3600_000, "n");
    assert.equal(location(await GET(cbReq(old, "&code=c", "n"))).searchParams.get("ebay"), "error");
    const state = makeState("tok-u1", "/ebay", SECRET, Date.now(), "n");
    const declined = location(await GET(cbReq(state, "&error=access_denied", "n")));
    assert.equal(declined.pathname, "/ebay");
    assert.equal(declined.searchParams.get("ebay"), "declined");
    const stale = makeState("bad", "/ebay", SECRET, Date.now(), "n"); // Supabase refuses the stored session token
    assert.equal(location(await GET(cbReq(stale, "&code=c", "n"))).searchParams.get("ebay"), "expired");
  } finally { ebayEnv(false); }
});

test("ebay callback: a token whose owner cannot be named is refused (identity_failed) and nothing is stored", async () => {
  ebayEnv(true);
  try {
    handlers.push((url) => {
      if (url.pathname === "/identity/v1/oauth2/token") return j({ access_token: "at", refresh_token: "rt", refresh_token_expires_in: 100 });
      if (url.pathname === "/commerce/identity/v1/user/") return j({}, 500);
      return undefined;
    });
    const { GET } = await import("../app/api/ebay/auth/callback/route.ts");
    const state = makeState("tok-u1", "/ebay", SECRET, Date.now(), "n");
    const r = await GET(cbReq(state, "&code=c", "n"));
    assert.equal(location(r).searchParams.get("ebay"), "identity_failed");
    assert.ok(!seen.some((s) => s.includes("/rest/v1/ebay_tokens")), "no token row written");
    assert.match(r.headers.get("set-cookie") ?? "", /Max-Age=0/);
  } finally { ebayEnv(false); }
});

test("ebay callback: an eBay token failure redirects with the reason, never a stack", async () => {
  ebayEnv(true);
  try {
    handlers.push((url) => (url.pathname === "/identity/v1/oauth2/token" ? j({ error_description: "code expired" }, 400) : undefined));
    const { GET } = await import("../app/api/ebay/auth/callback/route.ts");
    const state = makeState("tok-u1", "/ebay", SECRET, Date.now(), "n");
    const r = await GET(cbReq(state, "&code=c", "n"));
    assert.match(location(r).searchParams.get("ebay") ?? "", /^error:eBay sign-in failed: code expired/);
  } finally { ebayEnv(false); }
});

// ---- entry route -------------------------------------------------------------------------------

test("entry route: signed out is 401; bad bodies are 400; a database failure is a generic 500 with no raw message", async () => {
  const { POST } = await import("../app/api/entry/route.ts");
  const url = "https://app.test/api/entry";
  assert.equal((await POST(post(url, "{}"))).status, 401);
  const h = { authorization: "Bearer tok-u1" };
  assert.equal((await POST(post(url, "nope", h))).status, 400);
  assert.equal((await POST(post(url, JSON.stringify({ rows: [{ set: "s", cardNo: "", hint: "" }] }), h))).status, 400);
  assert.equal((await POST(post(url, JSON.stringify({ rows: [] }), h))).status, 400);
  handlers.push((u) => (u.pathname.startsWith("/rest/v1/") ? j({ message: "JWT expired: secret-detail-from-postgres" }, 401) : undefined));
  const r = await POST(post(url, JSON.stringify({ rows: [{ set: "2026 Topps Chrome", cardNo: "7", hint: "" }] }), h));
  assert.equal(r.status, 500);
  const text = await r.text();
  assert.ok(!text.includes("secret-detail"), text);
});

// ---- comps route -------------------------------------------------------------------------------

test("comps route: signed out is 401; an unknown card is 404; a database error is 400", async () => {
  const { POST } = await import("../app/api/cards/[id]/comps/route.ts");
  const ctx = { params: Promise.resolve({ id: "c1" }) };
  assert.equal((await POST(post("https://app.test/api/cards/c1/comps", null), ctx)).status, 401);
  handlers.push((u) => (u.pathname === "/rest/v1/cards" ? j(null) : undefined));
  assert.equal((await POST(post("https://app.test/api/cards/c1/comps", null, { authorization: "Bearer tok-u1" }), ctx)).status, 404);
  handlers = [(u) => (u.pathname === "/rest/v1/cards" ? j({ message: "boom" }, 500) : undefined)];
  assert.equal((await POST(post("https://app.test/api/cards/c1/comps", null, { authorization: "Bearer tok-u1" }), ctx)).status, 400);
});

test("comps route: a comps row fetched under a minute ago is returned as cached even for ?refresh=1 (throttle)", async () => {
  const { POST } = await import("../app/api/cards/[id]/comps/route.ts");
  const { compsQuery } = await import("./values.ts");
  const card = { year: 2026, brand: "Topps", set_name: "Chrome", subset: null, player_names: "A B", card_number: "7", parallel: null, serial_to: null };
  const query = compsQuery(card);
  handlers.push((u) => {
    if (u.pathname === "/rest/v1/cards") return j(card);
    if (u.pathname === "/rest/v1/ebay_comps_cache") return j({ query, comps: [], fetched_at: new Date(Date.now() - 5_000).toISOString() });
    return undefined;
  });
  process.env.CC_MCP_URL = "http://cc.test/mcp";
  try {
    const r = await POST(post("https://app.test/api/cards/c1/comps?refresh=1", null, { authorization: "Bearer tok-u1" }), { params: Promise.resolve({ id: "c1" }) });
    assert.equal(((await r.json()) as { status: string }).status, "cached");
    assert.ok(!seen.some((s) => s.includes("cc.test")), "the MCP was not called");
  } finally { delete process.env.CC_MCP_URL; }
});

test("account-deletion POST: a signed notice whose erase fails answers 503 and pings the alert webhook", async () => {
  const { createSign, generateKeyPairSync } = await import("node:crypto");
  const { POST } = await import("../app/api/ebay/account-deletion/route.ts");
  const body = JSON.stringify({ notification: { data: { userId: "ebay-u", username: "seller" } } });
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const signature = createSign("sha1").update(body).sign(privateKey, "base64");
  const header = Buffer.from(JSON.stringify({ alg: "ecdsa", kid: "kid-route-alert", signature, digest: "SHA1" })).toString("base64");
  const pem = publicKey.export({ type: "spki", format: "pem" }) as string;
  const alerts: string[] = [];
  handlers.push(
    (u) => (u.pathname.endsWith("/oauth2/token") ? j({ access_token: "app" }) : undefined),
    (u) => (u.pathname.includes("/public_key/kid-route-alert") ? j({ key: pem, digest: "SHA1" }) : undefined),
    (u, init) => (u.origin === "https://alert.test" ? (alerts.push(String(init?.body)), new Response("ok")) : undefined),
  );
  const saved = { ...process.env };
  Object.assign(process.env, { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "sec", EBAY_RUNAME: "ru", DELETION_ALERT_WEBHOOK: "https://alert.test/hook" });
  delete process.env.SUPABASE_SECRET_KEY; // no admin client: the erase cannot run
  try {
    const r = await POST(post("https://app.test/api/ebay/account-deletion", body, { "x-ebay-signature": header }));
    assert.equal(r.status, 503);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /erase FAILED for seller/);
  } finally {
    process.env = saved;
  }
});
