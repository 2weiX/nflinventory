// S16: the ingest endpoints and the request queue, with Supabase faked at the network edge.
import { afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { loadRoute, post, SB, SB_ENV, stubFetch, useEnv, type Handler } from "./routeHarness.ts";

type R = Record<string, (req: Request) => Promise<Response> | Response>;
let boards: R, requests: R;
let net: ReturnType<typeof stubFetch> | undefined;
const TOKEN = "t".repeat(64);
const OWNER = "00000000-0000-4000-8000-0000000000aa"; // fixture uuid
const H = { authorization: `Bearer ${TOKEN}` };

before(async () => {
  useEnv(SB_ENV);
  boards = await loadRoute<R>("app/api/ingest/boards/route.ts");
  requests = await loadRoute<R>("app/api/ingest/requests/route.ts");
});
beforeEach(() => { useEnv({ INGEST_TOKEN: TOKEN, OWNER_USER_ID: OWNER, SUPABASE_SECRET_KEY: "sb_secret_test" }); });
afterEach(() => { net?.restore(); net = undefined; for (const k of ["INGEST_TOKEN", "OWNER_USER_ID", "SUPABASE_SECRET_KEY"]) delete process.env[k]; });

let rpcReply: Response | null = null;
const rpc: Handler = (url) => (url.pathname === "/rest/v1/rpc/ingest_boards" ? rpcReply ?? Response.json({ boards: 1, spots: 1 }) : undefined);
const withNet = (...h: Handler[]) => (net = stubFetch(rpc, ...h));
beforeEach(() => { rpcReply = null; });
const rpcCalls = () => net!.calls.filter((c) => c.url.endsWith("/rest/v1/rpc/ingest_boards"));

const B = { break_id: "6155252", seller: "zo20rips", product: "2026 Topps Inception", boxes: 4, mechanic: "list", currency: "EUR", priced_at: "2026-11-21T22:00:00Z",
  spots: [{ name: "Las Vegas Raiders", kind: "team", ask_cents: 3100, room_cents: 2850, card_cents: 2400, max_bid_cents: 2400 }] };
const URL_B = "https://app.test/api/ingest/boards";
const URL_R = "https://app.test/api/ingest/requests";

test("ingest: no token, a wrong token and a wrong scheme are 401 and nothing is called", async () => {
  withNet();
  assert.equal((await boards.POST(post(URL_B, { version: 1, boards: [B] }))).status, 401);
  assert.equal((await boards.POST(post(URL_B, { version: 1, boards: [B] }, { authorization: "Bearer nope" }))).status, 401);
  assert.equal((await boards.POST(post(URL_B, { version: 1, boards: [B] }, { authorization: `Basic ${TOKEN}` }))).status, 401);
  assert.equal((await requests.GET(new Request(URL_R))).status, 401);
  assert.equal(net!.calls.length, 0);
});

test("ingest: with INGEST_TOKEN unset the endpoint is closed (503), never open", async () => {
  delete process.env.INGEST_TOKEN;
  withNet();
  assert.equal((await boards.POST(post(URL_B, { version: 1, boards: [B] }, { authorization: "Bearer " }))).status, 503);
  assert.equal((await boards.POST(post(URL_B, { version: 1, boards: [B] }, H))).status, 503);
  assert.equal(net!.calls.length, 0);
});

test("ingest: unknown version and malformed boards are 400 with the reason, and nothing is written", async () => {
  withNet();
  let res = await boards.POST(post(URL_B, { version: 2, boards: [B] }, H));
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /unsupported version/);
  res = await boards.POST(post(URL_B, { version: 1, boards: [{ ...B, boxes: 0 }] }, H));
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /boxes/);
  res = await boards.POST(post(URL_B, { version: 1, boards: [{ ...B, spots: [] }] }, H));
  assert.equal(res.status, 400);
  assert.equal((await boards.POST(post(URL_B, "{nope", H))).status, 400);
  assert.equal(rpcCalls().length, 0);
});

test("ingest: a good push is ONE rpc call as the owner, with every board (all or nothing)", async () => {
  withNet();
  const res = await boards.POST(post(URL_B, { version: 1, boards: [B, { ...B, break_id: "2" }] }, H));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, boards: 1, spots: 1 });
  assert.equal(rpcCalls().length, 1);
  const body = rpcCalls()[0].body as { p_user: string; p_boards: { break_id: string }[] };
  assert.equal(body.p_user, OWNER);
  assert.deepEqual(body.p_boards.map((b) => b.break_id), ["6155252", "2"]);
});

test("ingest: sending the same board twice calls the same replace-by-break-id rpc with the newer spots", async () => {
  withNet();
  await boards.POST(post(URL_B, { version: 1, boards: [B] }, H));
  await boards.POST(post(URL_B, { version: 1, boards: [{ ...B, spots: [{ ...B.spots[0], ask_cents: 2000 }] }] }, H));
  const calls = rpcCalls().map((c) => (c.body as { p_boards: { break_id: string; spots: { ask_cents: number }[] }[] }).p_boards[0]);
  assert.deepEqual(calls.map((b) => b.break_id), ["6155252", "6155252"]);
  assert.equal(calls[1].spots[0].ask_cents, 2000);
});

test("ingest: a database error is a 500 that says nothing was written", async () => {
  rpcReply = Response.json({ code: "XX000", message: "boom", details: null, hint: null }, { status: 400 });
  withNet();
  const res = await boards.POST(post(URL_B, { version: 1, boards: [B] }, H));
  assert.equal(res.status, 500);
  assert.match((await res.json()).message, /nothing was written/);
});

test("ingest: a missing secret key or owner is a 503 naming it", async () => {
  delete process.env.SUPABASE_SECRET_KEY;
  withNet();
  let res = await boards.POST(post(URL_B, { version: 1, boards: [B] }, H));
  assert.equal(res.status, 503);
  assert.match((await res.json()).message, /SUPABASE_SECRET_KEY/);
  useEnv({ SUPABASE_SECRET_KEY: "k" });
  delete process.env.OWNER_USER_ID;
  res = await boards.POST(post(URL_B, { version: 1, boards: [B] }, H));
  assert.match((await res.json()).message, /OWNER_USER_ID/);
  useEnv({ OWNER_USER_ID: "not-a-uuid" });
  assert.equal((await boards.POST(post(URL_B, { version: 1, boards: [B] }, H))).status, 503);
});

test("requests: GET lists the owner's waiting requests; the secret key is the only credential used", async () => {
  withNet((url) => (url.pathname === "/rest/v1/board_requests" ? Response.json([{ break_id: "6155252", url: null, created_at: "2026-12-16T10:00:00Z" }]) : undefined));
  const res = await requests.GET(new Request(URL_R, { headers: H }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { requests: [{ break_id: "6155252", url: null, created_at: "2026-12-16T10:00:00Z" }] });
  const call = net!.calls.find((c) => c.url.includes("/rest/v1/board_requests"))!;
  assert.ok(call.url.includes(`user_id=eq.${OWNER}`));
  assert.ok(call.url.includes("status=eq.waiting"));
  assert.ok(call.url.startsWith(SB));
});

test("requests: POST marks a waiting request failed with a reason; bad bodies are 400", async () => {
  withNet((url, init) => (url.pathname === "/rest/v1/board_requests" && init?.method === "PATCH" ? Response.json([{ break_id: "6155252" }]) : undefined));
  assert.equal((await requests.POST(post(URL_R, { break_id: "6155252", status: "failed" }, H))).status, 400);
  assert.equal((await requests.POST(post(URL_R, { break_id: "6155252", status: "priced", reason: "x" }, H))).status, 400);
  assert.equal((await requests.POST(post(URL_R, { break_id: "6155252", status: "failed", reason: "x" }))).status, 401);
  const res = await requests.POST(post(URL_R, { break_id: "6155252", status: "failed", reason: "board not found" }, H));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, updated: 1 });
  const patch = net!.calls.find((c) => c.method === "PATCH")!;
  assert.equal((patch.body as { status: string }).status, "failed");
});

test("the migration, the endpoints and the docs agree: no secret in the repo, secret key server-side only", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const root = new URL("..", import.meta.url);
  const sql = readFileSync(new URL("supabase/migrations/0016_boards.sql", root), "utf8");
  // only the server writes boards and spots: no insert/update/delete policy on them, the ingest function is service_role only
  for (const t of ["boards", "board_spots"]) assert.doesNotMatch(sql, new RegExp(`create policy [^;]*on public\\.${t} for (all|insert|update|delete)`, "i"));
  assert.match(sql, /revoke all on function public\.ingest_boards\(uuid, jsonb\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.ingest_boards\(uuid, jsonb\) to service_role/);
  const clientFiles = ["app/boards/page.tsx", "app/boards/[id]/page.tsx"].map((f) => readFileSync(new URL(f, root), "utf8")).join("\n");
  assert.doesNotMatch(clientFiles, /INGEST_TOKEN|SUPABASE_SECRET_KEY|OWNER_USER_ID/);
  assert.ok(readdirSync(new URL("supabase/migrations", root)).includes("0016_boards.sql"));
  assert.match(readFileSync(new URL(".env.example", root), "utf8"), /^# INGEST_TOKEN=\s+#/m); // documented with NO value
});
