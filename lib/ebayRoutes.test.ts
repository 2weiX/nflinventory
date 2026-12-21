// The eBay routes: OAuth callback, draft, account deletion. Real route code, Supabase and eBay faked at the network edge.
import { afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, createSign } from "node:crypto";
import { authHandler, loadRoute, pgError, post, rest, SB, SB_ENV, stubFetch, useEnv, type Handler } from "./routeHarness.ts";
import { encrypt, NONCE_COOKIE } from "./ebayAuth.ts";
import { createOAuthState } from "./ebayOAuthState.ts";
import { challengeResponse, verifySignature } from "./ebayDeletion.ts";

const SECRET = "route-test-secret";
const EBAY_ENV = { EBAY_CLIENT_ID: "cid", EBAY_CLIENT_SECRET: "csec", EBAY_RUNAME: "ru-name", EBAY_TOKEN_ENCRYPTION_KEY: SECRET, EBAY_ENV: "sandbox", EBAY_VERIFICATION_TOKEN: "v".repeat(40) };
type R = Record<string, (req: Request, ctx?: unknown) => Promise<Response> | Response>;

let callback: R, draft: R, deletion: R;
let net: ReturnType<typeof stubFetch> | undefined;
before(async () => {
  useEnv(SB_ENV);
  callback = await loadRoute<R>("app/api/ebay/auth/callback/route.ts");
  draft = await loadRoute<R>("app/api/ebay/draft/route.ts");
  deletion = await loadRoute<R>("app/api/ebay/account-deletion/route.ts");
});
const setEbay = () => useEnv({ ...EBAY_ENV, SUPABASE_SECRET_KEY: "sb_secret_test" }); // adminClient() needs the secret key (the server-side state design)
const clearEbay = () => { for (const k of Object.keys(EBAY_ENV)) delete process.env[k]; delete process.env.SUPABASE_SECRET_KEY; delete process.env.EBAY_DELETION_ENDPOINT; };
afterEach(() => { net?.restore(); net = undefined; clearEbay(); });
const withNet = (...h: Handler[]) => (net = stubFetch(...h, authHandler));

// ---------------------------------------------------------------------------------------------------
// OAuth callback
// ---------------------------------------------------------------------------------------------------

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const seeded: { state_hash: string; browser_hash: string; user_id: string; ret: string; expires_at: string }[] = [];
const stateDb = {
  from: (tname: string) => tname === "ebay_oauth_states"
    ? { delete: () => ({ lt: async () => ({ data: null, error: null }) }),
        insert: async (row: { state_hash: string; browser_hash: string; user_id: string; ret: string; expires_at: string }) => { seeded.push(row); return { error: null }; } }
    : { data: [], error: null },
} as never;
const stateFor = async (over: { ret?: string; now?: number } = {}) =>
  createOAuthState(stateDb, "U1", over.ret ?? "/ebay", over.now ?? Date.now());
const cb = (state: string, extra = "", cookie: string | null = null) =>
  new Request(`https://app.test/api/ebay/auth/callback?state=${encodeURIComponent(state)}${extra}`, { headers: cookie ? { cookie } : {} });
const dest = (res: Response) => new URL(res.headers.get("location")!);
const cb2 = async (over: { ret?: string; now?: number } = {}, extra = "") => {
  const flow = await stateFor(over);
  return cb(flow.state, extra, `${NONCE_COOKIE}=${flow.browserSecret}`);
};
/** The net handlers need the ebay_oauth_states table: a DELETE by state_hash returns (and burns) the seeded row. */
const statesHandler: Handler = (url, init) => {
  if (!url.pathname.includes("ebay_oauth_states")) return undefined;
  const method = (init?.method ?? "GET").toUpperCase();
  if (method === "DELETE") {
    const h = (url.searchParams.get("state_hash") ?? "").replace(/^eq\./, "");
    const match = seeded.find((r) => r.state_hash === h);
    const rest = seeded.filter((r) => r.state_hash !== h);
    seeded.length = 0; seeded.push(...rest);
    return Response.json(match ? [match] : []);
  }
  return Response.json([]);
};
const withStateNet = (...h: Handler[]) => withNet(statesHandler, ...h);

const tokenOk: Handler = (url) => url.pathname === "/identity/v1/oauth2/token"
  ? Response.json({ access_token: "ebay-access", refresh_token: "ebay-refresh-SECRET", refresh_token_expires_in: 47304000 }) : undefined;
const identityOk: Handler = (url) => url.pathname === "/commerce/identity/v1/user/" ? Response.json({ userId: "ebay-user-1", username: "seller1" }) : undefined;

test("callback: not configured, or a garbage state, goes home with ebay=error and touches nothing", async () => {
  withStateNet();
  assert.equal(dest(await callback.GET(await cb2())).searchParams.get("ebay"), "error"); // no EBAY_* env yet
  setEbay();
  const res = await callback.GET(cb("not-a-real-state"));
  assert.equal(res.status, 401);
  assert.match(await res.text(), /not started in this browser/);
});

test("callback: an EXPIRED state is refused before eBay or Supabase is called", async () => {
  setEbay();
  withStateNet();
  const old = await stateFor({ now: Date.now() - 16 * 60_000 }); // states live 15 minutes
  const res = await callback.GET(cb(old.state, "&code=abc"));
  assert.equal(res.status, 401);
  assert.match(await res.text(), /not started in this browser/);
  assert.ok(!net!.calls.some((c) => c.url.includes("ebay.com")), "no eBay exchange");
});

test("callback: a nonce that does not match the cookie is a 401 and the nonce cookie is cleared", async () => {
  setEbay();
  withStateNet();
  for (const cookie of [`${NONCE_COOKIE}=someone-elses`, null, "other=1"]) {
    const res = await callback.GET(cb((await stateFor()).state, "&code=abc", cookie));
    assert.equal(res.status, 401, String(cookie));
    assert.match(res.headers.get("set-cookie")!, new RegExp(`${NONCE_COOKIE}=; .*Max-Age=0`));
    assert.match(await res.text(), /not started in this browser/);
  }
});

test("callback: the user declining on eBay goes back with ebay=declined", async () => {
  setEbay();
  withStateNet();
  const res = await callback.GET(await cb2(undefined, "&error=access_denied"));
  assert.equal(dest(res).searchParams.get("ebay"), "declined");
  assert.equal(dest(res).pathname, "/ebay");
  assert.equal((await callback.GET(await cb2())).headers.get("location")?.includes("declined"), true, "no code at all counts as declined");
});

test("callback: identity_failed - eBay will not say who the account is, so NO token is stored", async () => {
  setEbay();
  withStateNet(tokenOk, (url) => (url.pathname === "/commerce/identity/v1/user/" ? new Response("{}", { status: 500 }) : undefined), rest({ ebay_tokens: [] }));
  const res = await callback.GET(await cb2(undefined, "&code=abc"));
  assert.equal(dest(res).searchParams.get("ebay"), "identity_failed");
  assert.ok(!net!.calls.some((c) => c.url.includes("/rest/v1/ebay_tokens")), "nothing written");
  // an identity reply with neither id nor username is the same failure
  net!.restore();
  withStateNet(tokenOk, (url) => (url.pathname === "/commerce/identity/v1/user/" ? Response.json({}) : undefined), rest({ ebay_tokens: [] }));
  assert.equal(dest(await callback.GET(await cb2(undefined, "&code=abc"))).searchParams.get("ebay"), "identity_failed");
});

test("callback: success stores the refresh token ENCRYPTED for the signed-in user and never leaks it into the redirect", async () => {
  setEbay();
  withStateNet(tokenOk, identityOk, rest({ ebay_tokens: [] }));
  const res = await callback.GET(await cb2(undefined, "&code=the-code"));
  assert.equal(dest(res).searchParams.get("ebay"), "connected");
  assert.equal(dest(res).pathname, "/ebay");
  assert.match(res.headers.get("set-cookie")!, /Max-Age=0/);
  assert.ok(!res.headers.get("location")!.includes("SECRET"));
  const exchange = net!.calls.find((c) => c.url.includes("/oauth2/token"))!;
  assert.match(String(exchange.body), /grant_type=authorization_code/);
  assert.match(String(exchange.body), /code=the-code/);
  const write = net!.calls.find((c) => c.url.includes("/rest/v1/ebay_tokens"))!;
  const row = write.body as Record<string, unknown>;
  assert.equal(row.user_id, "U1");
  assert.equal(row.ebay_user_id, "ebay-user-1");
  assert.equal(row.ebay_username, "seller1");
  assert.ok(!JSON.stringify(row).includes("ebay-refresh-SECRET"), "the refresh token is not stored in the clear");
  assert.notEqual(row.refresh_token_enc, "ebay-refresh-SECRET");
  assert.ok(row.refresh_expires_at);
});

test("callback: eBay's code exchange failing, no refresh token, or a failed save each end as an error redirect", async () => {
  setEbay();
  withStateNet((url) => (url.pathname === "/identity/v1/oauth2/token" ? Response.json({ error_description: "code expired" }, { status: 400 }) : undefined));
  // states are single-use: each sub-case seeds its own flow
  const flow1 = await stateFor();
  const failed = dest(await callback.GET(cb(flow1.state, "&code=x", `${NONCE_COOKIE}=${flow1.browserSecret}`)));
  assert.match(failed.searchParams.get("ebay")!, /^error:eBay sign-in failed: code expired/);
  net!.restore();
  withStateNet((url) => (url.pathname === "/identity/v1/oauth2/token" ? Response.json({ access_token: "a" }) : undefined));
  const flow2 = await stateFor();
  assert.equal(dest(await callback.GET(cb(flow2.state, "&code=x", `${NONCE_COOKIE}=${flow2.browserSecret}`))).searchParams.get("ebay"), "error");
  net!.restore();
  withStateNet(tokenOk, identityOk, rest({ ebay_tokens: () => pgError("rls denied", 403, "42501") }));
  const flow3 = await stateFor();
  assert.equal(dest(await callback.GET(cb(flow3.state, "&code=x", `${NONCE_COOKIE}=${flow3.browserSecret}`))).searchParams.get("ebay"), "error");
});

test("callback: the return path in the state cannot be turned into an open redirect", async () => {
  setEbay();
  withStateNet();
  const res = await callback.GET(await cb2({ ret: "//evil.test/x" }, "&error=access_denied"));
  assert.equal(dest(res).origin, "https://app.test");
  assert.equal(dest(res).pathname, "/");
});

// ---------------------------------------------------------------------------------------------------
// Draft route
// ---------------------------------------------------------------------------------------------------

const D = "https://app.test/api/ebay/draft";
const bearer = { authorization: "Bearer good-token" };
const CARD = {
  id: "11111111-2222-3333-4444-555555555555", year: 2026, brand: "Topps", set_name: "Chrome", subset: null, card_number: "101", player_names: "Caleb Williams",
  team: "Bears", jersey_number: null, parallel: null, serial_to: null, serial_number: null, is_rookie: true, is_auto: false, auto_type: null, is_patch: false,
  grader: null, grade: null, grading_candidate: null, cost_cents: null, comp_cents: null, estimate_cents: 4500, list_price_cents: null, status: "in_stock",
  ebay_epid: null, ebay_catalog_title: null, ebay_reference_ids: null, price_source_url: null, notes: null, lot_id: null,
};
const fx: Handler = (url) => (url.hostname.includes("bundesbank") || url.hostname.includes("frankfurter") ? Response.json({ base: "EUR", date: "2026-12-14", rates: { USD: 1.0 } }) : undefined);
const tokenRow = () => [{ refresh_token_enc: encrypt("refresh-1", SECRET) }];
const ebayApi = (calls: string[] = [], over: Record<string, () => Response> = {}): Handler => (url, init) => {
  if (!url.hostname.endsWith("ebay.com")) return undefined;
  calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
  for (const [k, v] of Object.entries(over)) if (`${init?.method ?? "GET"} ${url.pathname}`.includes(k)) return v();
  if (url.pathname === "/identity/v1/oauth2/token") return Response.json({ access_token: "at" });
  if (url.pathname.includes("/inventory_item/")) return new Response(null, { status: 204 });
  if (url.pathname.endsWith("/offer") && (init?.method ?? "GET") === "GET") return new Response("{}", { status: 404 });
  if (url.pathname.endsWith("/offer")) return Response.json({ offerId: "OFFER-7" }, { status: 201 });
  return new Response("{}", { status: 404 });
};

test("draft: signed out is 401, a missing card_id is 400 - for both POST and DELETE", async () => {
  withNet();
  for (const verb of ["POST", "DELETE"]) {
    const call = (h: Record<string, string>, body: unknown) => draft[verb](new Request(D, { method: verb, headers: { "content-type": "application/json", ...h }, body: JSON.stringify(body) }));
    assert.equal((await call({}, { card_id: "x" })).status, 401, verb);
    assert.equal((await call({ authorization: "Bearer stale" }, { card_id: "x" })).status, 401, verb);
    const bad = await call(bearer, {});
    assert.equal(bad.status, 400, verb);
    assert.equal((await bad.json()).error, "bad_request");
    assert.equal((await call(bearer, { card_id: 42 })).status, 400, verb);
  }
});

test("draft: DraftError codes map to their HTTP status", async () => {
  // not configured -> 503
  withNet(rest({ cards: [CARD] }));
  let res = await draft.POST(post(D, { card_id: CARD.id }, bearer));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "not_configured");
  setEbay();
  // card not found -> 404
  net!.restore();
  withNet(rest({ cards: [] }));
  assert.equal((await draft.POST(post(D, { card_id: "nope" }, bearer))).status, 404);
  // not connected -> 409
  net!.restore();
  withNet(rest({ cards: [CARD], ebay_tokens: [] }), fx);
  res = await draft.POST(post(D, { card_id: CARD.id }, bearer));
  assert.equal(res.status, 409);
  assert.match((await res.json()).message, /Connect your eBay account/);
  // card in a lot -> 409
  net!.restore();
  withNet(rest({ cards: [{ ...CARD, lot_id: "L1" }], ebay_tokens: tokenRow() }), fx);
  assert.equal((await draft.POST(post(D, { card_id: CARD.id }, bearer))).status, 409);
  // no price -> 422, grader without grade -> 422
  net!.restore();
  withNet(rest({ cards: [{ ...CARD, estimate_cents: null }], ebay_tokens: tokenRow() }), fx);
  assert.equal((await draft.POST(post(D, { card_id: CARD.id }, bearer))).status, 422);
  net!.restore();
  withNet(rest({ cards: [{ ...CARD, grader: "PSA" }], ebay_tokens: tokenRow() }), fx, ebayApi());
  res = await draft.POST(post(D, { card_id: CARD.id }, bearer));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error, "no_grade");
});

test("draft: an eBay refusal is 502 with eBay's words; a database failure while saving is 500", async () => {
  setEbay();
  withNet(rest({ cards: [CARD], ebay_tokens: tokenRow(), listings: [] }), fx,
    ebayApi([], { "PUT /sell/inventory/v1/inventory_item": () => Response.json({ errors: [{ longMessage: "Category is invalid." }] }, { status: 400 }) }));
  const res = await draft.POST(post(D, { card_id: CARD.id }, bearer));
  assert.equal(res.status, 502);
  assert.match((await res.json()).message, /Category is invalid/);
  net!.restore();
  withNet(rest({ cards: [CARD], ebay_tokens: tokenRow(), listings: (m) => (m === "POST" ? pgError("disk full") : Response.json([])) }), fx, ebayApi());
  const saved = await draft.POST(post(D, { card_id: CARD.id }, bearer));
  assert.equal(saved.status, 500);
  assert.match((await saved.json()).message, /OFFER-7/);
});

test("draft: the happy path makes an UNPUBLISHED offer and a listings row, as the signed-in user, and never publishes", async () => {
  setEbay();
  const ebayCalls: string[] = [];
  withNet(rest({ cards: [CARD], ebay_tokens: tokenRow(), listings: (m) => (m === "POST" ? Response.json({ id: "L-new" }, { status: 201 }) : Response.json([])) }), fx, ebayApi(ebayCalls));
  const res = await draft.POST(post(D, { card_id: CARD.id }, bearer));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.offerId, "OFFER-7");
  assert.equal(body.already, false);
  assert.ok(ebayCalls.some((c) => c.startsWith("POST") && c.endsWith("/sell/inventory/v1/offer")));
  assert.ok(!ebayCalls.some((c) => c.includes("publish")), "publishing is never reachable from this route");
  const row = net!.calls.find((c) => c.method === "POST" && c.url.includes("/rest/v1/listings"))!.body as Record<string, unknown>;
  assert.equal(row.status, "draft");
  assert.equal(row.external_id, "OFFER-7");
});

test("draft: a malformed spec is 400 bad_spec; a valid spec reaches eBay as an auction offer", async () => {
  setEbay();
  withNet(rest({ cards: [CARD], ebay_tokens: tokenRow(), listings: (m) => (m === "POST" ? Response.json({ id: "L-new" }, { status: 201 }) : Response.json([])) }), fx, ebayApi());
  for (const spec of [{ format: "dutch", priceCents: 100 }, { format: "auction", priceCents: -5 }, { format: "fixed_price", priceCents: 100, durationDays: 7 }, "x"]) {
    const res = await draft.POST(post(D, { card_id: CARD.id, spec }, bearer));
    assert.equal(res.status, 400, JSON.stringify(spec));
    assert.equal((await res.json()).error, "bad_spec");
  }
  const ok = await draft.POST(post(D, { card_id: CARD.id, spec: { format: "auction", priceCents: 1000, buyItNowCents: 2000, durationDays: 10 } }, bearer));
  assert.equal(ok.status, 200);
  const offer = net!.calls.find((c) => c.method === "POST" && c.url.endsWith("/sell/inventory/v1/offer"))!.body as { format: string; listingDuration: string };
  assert.equal(offer.format, "AUCTION");
  assert.equal(offer.listingDuration, "DAYS_10");
  const row = net!.calls.find((c) => c.method === "POST" && c.url.includes("/rest/v1/listings"))!.body as Record<string, unknown>;
  assert.equal(row.format, "auction");
  assert.equal(row.price_cents, 1000);
});

test("draft: DELETE releases nothing when the card has no draft (404)", async () => {
  setEbay();
  withNet(rest({ listings: [] }));
  const res = await draft.DELETE(new Request(D, { method: "DELETE", headers: { "content-type": "application/json", ...bearer }, body: JSON.stringify({ card_id: CARD.id }) }));
  assert.equal(res.status, 404);
});

// ---------------------------------------------------------------------------------------------------
// Account-deletion route + signature verification
// ---------------------------------------------------------------------------------------------------

// An ECDSA P-256 key pair and a signature made with it, in eBay's wire format (docs: "Marketplace Account
// Deletion"): the x-ebay-signature header is base64(JSON{alg,kid,signature,digest}), the signature is base64 DER
// over the RAW body, digest SHA1; eBay's public-key endpoint answers { algorithm, digest, key } with the key as a
// PEM body that may have no line breaks. NOTE: signed by a test key, not by eBay - eBay's own private key is
// not available offline. The wire format and the verify path are the real ones.
const KID = "test-kid-1";
const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const KEY_ENDPOINT_BODY = { algorithm: "ECDSA", digest: "SHA1", key: `-----BEGIN PUBLIC KEY-----${spki}-----END PUBLIC KEY-----` };
const sign = (raw: string, kid = KID, key = privateKey) => {
  const signature = createSign("SHA1").update(raw).sign(key, "base64");
  return Buffer.from(JSON.stringify({ alg: "ecdsa", kid, signature, digest: "SHA1" })).toString("base64");
};
const keyServer = (counter = { n: 0 }): Handler => (url) => {
  if (url.pathname === "/identity/v1/oauth2/token") return Response.json({ access_token: "app-token" });
  if (url.pathname.startsWith("/commerce/notification/v1/public_key/")) {
    counter.n++;
    return decodeURIComponent(url.pathname.split("/").pop()!) === KID ? Response.json(KEY_ENDPOINT_BODY) : Response.json({ errors: [{ message: "unknown kid" }] }, { status: 404 });
  }
};
const cfg = { clientId: "cid", clientSecret: "csec", runame: "ru", sandbox: true };
const NOTICE = JSON.stringify({ metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION" }, notification: { data: { userId: "ebay-user-1", username: "seller1" } } });

test("verifySignature: accepts a genuine ECDSA signature over the raw body, in eBay's wire format", async () => {
  withNet(keyServer());
  assert.equal(await verifySignature(NOTICE, sign(NOTICE), cfg, fetch, Date.now()), true);
});

test("verifySignature: rejects a tampered body, a wrong key, a wrong kid, a missing or garbled header", async () => {
  withNet(keyServer());
  const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
  assert.equal(await verifySignature(NOTICE + " ", sign(NOTICE), cfg, fetch, Date.now()), false, "one byte of difference");
  assert.equal(await verifySignature(NOTICE, sign(NOTICE, KID, other), cfg, fetch, Date.now()), false, "signed by someone else");
  assert.equal(await verifySignature(NOTICE, sign(NOTICE, "unknown-kid"), cfg, fetch, Date.now()), false, "key lookup fails");
  assert.equal(await verifySignature(NOTICE, null, cfg), false);
  assert.equal(await verifySignature(NOTICE, "!!not base64 json!!", cfg), false);
});

test("verifySignature: the public key is cached per kid, and a failed lookup is not retried at once", async () => {
  const counter = { n: 0 };
  withNet(keyServer(counter));
  const t = Date.now() + 10 * 3_600_000; // a clock no other test has used, so the module cache starts cold for this kid
  const h = sign(NOTICE);
  assert.equal(await verifySignature(NOTICE, h, cfg, fetch, t), true);
  assert.equal(await verifySignature(NOTICE, h, cfg, fetch, t + 1000), true);
  assert.equal(counter.n, 1, "second verification used the cached key");
  const bad = sign(NOTICE, "kid-that-does-not-exist");
  await verifySignature(NOTICE, bad, cfg, fetch, t);
  const after = counter.n;
  await verifySignature(NOTICE, bad, cfg, fetch, t + 1000);
  assert.equal(counter.n, after, "a bad kid is remembered, so unauthenticated POSTs cannot make us call eBay each time");
});

const DEL = "https://app.test/api/ebay/account-deletion";
const notice = (headers: Record<string, string> = {}, body = NOTICE) => new Request(DEL, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

test("account deletion POST: no or bad signature is 412 and nothing is erased", async () => {
  setEbay();
  withNet(keyServer());
  for (const headers of [{} as Record<string, string>, { "x-ebay-signature": "garbage" }, { "x-ebay-signature": sign(NOTICE + "tampered") }]) {
    const res = await deletion.POST(notice(headers));
    assert.equal(res.status, 412);
    assert.equal((await res.json()).error, "bad_signature");
  }
  assert.ok(!net!.calls.some((c) => c.url.includes("/rest/v1/")), "no database call without a valid signature");
});

test("account deletion POST: without EBAY_* settings even a signed notice is 412 (cannot verify)", async () => {
  withNet(keyServer());
  assert.equal((await deletion.POST(notice({ "x-ebay-signature": sign(NOTICE) }))).status, 412);
});

test("account deletion POST: a verified notice erases that eBay user's listings and tokens (200 with the count)", async () => {
  setEbay();
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  const deleted: string[] = [];
  withNet(keyServer(), rest({
    ebay_tokens: (m, _u, _b, init) => {
      if (m === "DELETE") { deleted.push("ebay_tokens"); return new Response(null, { status: 204 }); }
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer sb_secret_test");
      return Response.json([{ user_id: "owner-1" }]);
    },
    listings: (m) => { if (m === "DELETE") deleted.push("listings"); return new Response(null, { status: 204 }); },
  }));
  const res = await deletion.POST(notice({ "x-ebay-signature": sign(NOTICE) }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { erased: 1, failed: [] });
  assert.deepEqual(deleted.sort(), ["ebay_tokens", "listings"]);
});

test("account deletion POST: a failed erase answers 503 so eBay retries; a missing secret key erases nothing and says so", async () => {
  setEbay();
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  withNet(keyServer(), rest({
    ebay_tokens: (m) => (m === "DELETE" ? pgError("boom", 500) : Response.json([{ user_id: "owner-1" }])),
    listings: () => new Response(null, { status: 204 }),
  }));
  const failing = await deletion.POST(notice({ "x-ebay-signature": sign(NOTICE) }));
  assert.equal(failing.status, 503);
  assert.match((await failing.json()).failed[0], /ebay_tokens/);
  delete process.env.SUPABASE_SECRET_KEY;
  const nokey = await deletion.POST(notice({ "x-ebay-signature": sign(NOTICE) }));
  assert.equal(nokey.status, 503);
  assert.match((await nokey.json()).failed[0], /nothing was erased/);
});

test("account deletion POST: a signed but malformed or empty notice is answered 200 (a retry cannot fix it)", async () => {
  setEbay();
  withNet(keyServer());
  const junk = "{not json";
  const res = await deletion.POST(notice({ "x-ebay-signature": sign(junk) }, junk));
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).failed, ["malformed body"]);
  const none = JSON.stringify({ notification: { data: {} } });
  assert.deepEqual(await (await deletion.POST(notice({ "x-ebay-signature": sign(none) }, none))).json(), { erased: 0, failed: [] });
});

test("account deletion GET: answers eBay's challenge with sha256(code + token + endpoint)", async () => {
  setEbay();
  withNet();
  const res = await deletion.GET(new Request(`${DEL}?challenge_code=abc123`));
  assert.deepEqual(await res.json(), { challengeResponse: challengeResponse("abc123", EBAY_ENV.EBAY_VERIFICATION_TOKEN, DEL) });
  process.env.EBAY_DELETION_ENDPOINT = "https://public.example/api/ebay/account-deletion";
  assert.equal((await (await deletion.GET(new Request(`${DEL}?challenge_code=abc123`))).json()).challengeResponse,
    challengeResponse("abc123", EBAY_ENV.EBAY_VERIFICATION_TOKEN, "https://public.example/api/ebay/account-deletion"));
  assert.equal((await deletion.GET(new Request(DEL))).status, 400);
  delete process.env.EBAY_VERIFICATION_TOKEN;
  assert.equal((await deletion.GET(new Request(`${DEL}?challenge_code=abc`))).status, 503);
});
