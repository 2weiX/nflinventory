import { test } from "node:test";
import assert from "node:assert/strict";

process.env.EBAY_TOKEN_ENCRYPTION_KEY = "test-secret-key";
const { signPhotoToken, verifyPhotoToken, photoTokenUser } = await import("./photoToken.ts");
const { loadRoute, authHandler, post, stubFetch, SB_ENV, useEnv } = await import("./routeHarness.ts");
const { GET } = await loadRoute("app/api/cards/[id]/photo/route.ts");
const tokenRoute = await loadRoute("app/api/photo-token/route.ts");

const USER = "11111111-2222-3333-4444-555555555555";
const CARD = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

test("sign/verify round-trip", () => {
  const t = signPhotoToken(USER, 1_000_000);
  assert.equal(verifyPhotoToken(t, 1_000_001), true);
  assert.equal(photoTokenUser(t, 1_000_001), USER);
});

test("expiry rejects", () => {
  const t = signPhotoToken(USER, 1_000_000, 600_000);
  assert.equal(verifyPhotoToken(t, 1_000_000 + 599_999), true);
  assert.equal(verifyPhotoToken(t, 1_000_000 + 600_000), false);
});

test("tamper and malformed input reject", () => {
  const t = signPhotoToken(USER, 1_000_000);
  const [u, exp, sig] = t.split(".");
  assert.equal(verifyPhotoToken(`22222222-2222-3333-4444-555555555555.${exp}.${sig}`, 1), false);
  assert.equal(verifyPhotoToken(`${u}.${Number(exp) + 1}.${sig}`, 1), false);
  assert.equal(verifyPhotoToken(`${u}.${exp}.${sig.replace(/.$/, sig.endsWith("0") ? "1" : "0")}`, 1), false);
  for (const bad of ["", "x", "a.b.c", `${u}.${exp}`, `${t}.extra`]) assert.equal(verifyPhotoToken(bad, 1), false);
});

test("photo route: pt path serves harness bytes as the token's user; bad token is 401", async () => {
  const real = globalThis.fetch;
  const env = { ...process.env };
  useEnv(SB_ENV);
  process.env.HARNESS_SCAN_URL = "http://harness.test/mcp";
  process.env.NFL_MCP_TOKEN = "t";
  let sent: { user?: string; card_id?: string; side?: string } = {};
  globalThis.fetch = (async (_u: unknown, init: { body: string }) => {
    sent = JSON.parse(init.body).params.arguments;
    const sc = { ok: true, image_b64: Buffer.from("JPEGBYTES").toString("base64") };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: sc } }));
  }) as typeof fetch;
  try {
    const ctx = { params: Promise.resolve({ id: CARD }) };
    const pt = signPhotoToken(USER);
    const ok = await (GET as (r: Request, c: unknown) => Promise<Response>)(new Request(`http://x/api/cards/${CARD}/photo?side=back&pt=${pt}`), ctx);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/jpeg");
    assert.equal(Buffer.from(await ok.arrayBuffer()).toString(), "JPEGBYTES");
    assert.deepEqual(sent, { user: USER, card_id: CARD, side: "back" });

    sent = {};
    const bad = await (GET as (r: Request, c: unknown) => Promise<Response>)(new Request(`http://x/api/cards/${CARD}/photo?pt=${pt.slice(0, -1)}0`), ctx);
    assert.equal(bad.status, 401);
    const expired = await (GET as (r: Request, c: unknown) => Promise<Response>)(new Request(`http://x/api/cards/${CARD}/photo?pt=${signPhotoToken(USER, Date.now() - 2 * 600_000)}`), ctx);
    assert.equal(expired.status, 401);
    assert.deepEqual(sent, {});
  } finally {
    globalThis.fetch = real;
    process.env = env;
  }
});

test("POST /api/photo-token: signed-in user gets { pt, exp }; no session is 401", async () => {
  useEnv(SB_ENV);
  const stub = stubFetch(authHandler);
  try {
    const ok = await tokenRoute.POST(post("http://x/api/photo-token", "", { authorization: "Bearer good-token" }));
    assert.equal(ok.status, 200);
    const j = await ok.json();
    assert.equal(j.pt.startsWith("U1."), true);
    assert.equal(j.exp > Date.now(), true);
    assert.equal((await tokenRoute.POST(post("http://x/api/photo-token", ""))).status, 401);
  } finally { stub.restore(); }
});
