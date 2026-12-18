// S6b: restore from the JSON backup. Happy path with ids kept, all-or-nothing duplicate refusal, one-transaction write, malformed files.
import { afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { authHandler, loadRoute, pgError, post, SB, SB_ENV, stubFetch, useEnv, type Handler } from "./routeHarness.ts";

type R = Record<string, (req: Request) => Promise<Response>>;
let route: R;
let net: ReturnType<typeof stubFetch> | undefined;
before(async () => { useEnv(SB_ENV); route = await loadRoute<R>("app/api/import/backup/route.ts"); });
afterEach(() => { net?.restore(); net = undefined; });

const AUTH = { authorization: "Bearer good-token" };
const T = "2026-01-02T03:04:05.000Z";
const backup = () => ({
  exported_at: T, version: 1,
  cards: [
    { id: "c1", user_id: "U1", card_number: "1", player_names: "A", created_at: T, lot_id: "L9", import_batch_id: "B9" },
    { id: "c2", user_id: "U1", card_number: "2", player_names: "B", created_at: "2026-02-01T00:00:00Z" },
  ],
  listings: [{ id: "l1", user_id: "U1", card_id: "c1", created_at: T }],
  sales: [{ id: "s1", user_id: "U1", card_id: "c2", channel: "ebay", price_cents: 500, created_at: T }],
  value_history: [{ id: "v1", user_id: "U1", card_id: "c1", value_cents: 900, source: "manual", created_at: T }],
});
type Rpc = { p_backup: Record<string, Record<string, unknown>[]> };
/** Stands in for the restore_backup database function (migration 0017), which does the check and all inserts in one transaction.
 *  `existing`: table → ids the user already has. `reply` overrides the function's answer. Every call is recorded. */
function db(existing: Record<string, string[]> = {}, reply?: unknown): Handler {
  return (url, init, body) => {
    if (url.origin !== SB || url.pathname !== "/rest/v1/rpc/restore_backup") return undefined;
    assert.equal((init?.method ?? "GET").toUpperCase(), "POST");
    if (reply !== undefined) return reply instanceof Response ? reply : Response.json(reply);
    const file = (body as Rpc).p_backup;
    const conflicts: Record<string, { count: number; ids: string[] }> = {};
    for (const [key, table] of [["cards", "cards"], ["listings", "listings"], ["sales", "sales"], ["value_history", "card_values"]]) {
      const ids = file[key].map((r) => r.id as string).filter((id) => (existing[table] ?? []).includes(id));
      if (ids.length) conflicts[key] = { count: ids.length, ids: ids.slice(0, 5) };
    }
    if (Object.keys(conflicts).length) return Response.json({ ok: false, error: "duplicates", conflicts });
    return Response.json({ ok: true, restored: { cards: file.cards.length, listings: file.listings.length, sales: file.sales.length, value_history: file.value_history.length } });
  };
}
const calls = () => net!.calls.filter((c) => c.url.includes("/rest/v1/"));
/** The whole restore must be ONE request: a single rpc, no per-table writes that could be left half done. */
const sent = () => calls().map((c) => `${c.method} ${new URL(c.url).pathname}`);
const payload = () => (calls()[0].body as Rpc).p_backup;
const run = (body: unknown, headers: Record<string, string> = AUTH) => route.POST(post("https://app.test/api/import/backup", body, headers));

test("happy path: one transaction carries every row with its original id and created_at, stamped with the user", async () => {
  net = stubFetch(db(), authHandler);
  const res = await run(backup());
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).restored, { cards: 2, listings: 1, sales: 1, value_history: 1 });
  assert.deepEqual(sent(), ["POST /rest/v1/rpc/restore_backup"], "exactly one request: no per-table writes that could half-succeed");
  const p = payload();
  assert.deepEqual(p.cards.map((c) => [c.id, c.created_at, c.user_id]), [["c1", T, "U1"], ["c2", "2026-02-01T00:00:00Z", "U1"]]);
  assert.equal(p.sales[0].id, "s1");
  assert.equal(p.value_history[0].id, "v1");
  assert.equal(p.listings[0].id, "l1");
});

test("one existing card id refuses everything: 409, names the id and the counts, nothing else is called", async () => {
  net = stubFetch(db({ cards: ["c2"], sales: ["s1"] }), authHandler);
  const res = await run(backup());
  assert.equal(res.status, 409);
  const { error, message } = await res.json();
  assert.equal(error, "duplicates");
  assert.match(message, /2 rows/);
  assert.match(message, /1 cards, 1 sales/);
  assert.match(message, /c2/);
  assert.match(message, /s1/);
  assert.match(message, /Nothing was restored/);
  assert.deepEqual(sent(), ["POST /rest/v1/rpc/restore_backup"]);
});

test("a duplicate value-history or listing id alone also refuses the whole file", async () => {
  for (const t of ["card_values", "listings"]) {
    net = stubFetch(db({ [t]: ["v1", "l1"] }), authHandler);
    assert.equal((await run(backup())).status, 409);
    net.restore();
  }
});

test("an id owned by another user (invisible to the pre-check) is refused by the same transaction: 409, nothing restored", async () => {
  net = stubFetch(db({}, { ok: false, error: "id_taken", message: "An id in this file is already used by another record (Key (id)=(c1) already exists)." }), authHandler);
  const res = await run(backup());
  assert.equal(res.status, 409);
  const { error, message } = await res.json();
  assert.equal(error, "duplicates");
  assert.match(message, /already used by another record/);
  assert.match(message, /Nothing was restored/);
});

test("a failure inside the transaction surfaces as an error and nothing is claimed restored", async () => {
  net = stubFetch(db({}, pgError("deadlock detected", 500, "40P01")), authHandler);
  const res = await run(backup());
  assert.equal(res.status, 500);
  assert.match((await res.json()).message, /Nothing was restored/);
  assert.deepEqual(sent(), ["POST /rest/v1/rpc/restore_backup"], "no compensating deletes: the database already rolled back");
});

test("a dangling card reference reported by the database is a 400 with its detail", async () => {
  net = stubFetch(db({}, { ok: false, error: "dangling", message: "A row points at a record that is neither in the file nor in your inventory (Key (card_id)=(ghost) is not present)." }), authHandler);
  const res = await run(backup());
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /ghost/);
});

test("malformed files are rejected with a plain message and no writes", async () => {
  const cases: [unknown, RegExp][] = [
    ["not json {", /not JSON/],
    [[], /JSON object/],
    [{ ...backup(), version: 2 }, /version/],
    [{ ...backup(), sales: undefined }, /"sales" must be a list/],
    [{ ...backup(), cards: [{ id: "c1", created_at: T, card_number: "1" }] }, /cards row 1 \(c1\) is missing required field "player_names"/],
    [{ ...backup(), cards: [{ player_names: "A", card_number: "1", created_at: T }] }, /has no id/],
    [{ ...backup(), cards: [{ id: "c1", player_names: "A", card_number: "1" }] }, /"created_at"/],
    [{ ...backup(), cards: [...backup().cards, backup().cards[0]] }, /repeats an id/],
  ];
  for (const [body, re] of cases) {
    net = stubFetch(db(), authHandler);
    const res = await run(body);
    assert.equal(res.status, 400, String(re));
    assert.match((await res.json()).message, re);
    assert.equal(calls().length, 0, "a malformed file never reaches the database");
    net.restore();
  }
});

test("no token is 401 and touches nothing", async () => {
  net = stubFetch(db(), authHandler);
  assert.equal((await run(backup(), {})).status, 401);
  assert.equal(calls().length, 0);
});
