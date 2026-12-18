import { test } from "node:test";
import assert from "node:assert/strict";
import { BUSY_MAX_RETRIES, BUSY_WAIT_MS, idsForMode, runBulkPrice, unpricedIds } from "./bulkPrice.ts";

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const harness = (script: Record<string, Response[]>) => {
  const calls: string[] = [];
  const waits: number[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    assert.equal(init.method, "POST");
    assert.equal((init.headers as Record<string, string>).authorization, "Bearer tok");
    assert.deepEqual(JSON.parse(init.body as string), { apply: "auto" });
    const id = url.split("/")[3];
    calls.push(id);
    return script[id].shift() ?? reply(200, { ok: true });
  }) as unknown as typeof fetch;
  return { calls, waits, deps: { fetchFn, token: "tok", sleep: async (ms: number) => { waits.push(ms); } } };
};

test("unpricedIds: only cards with neither comp nor estimate", () => {
  const cards = [
    { id: "a", comp_cents: null, estimate_cents: null },
    { id: "b", comp_cents: 100, estimate_cents: null },
    { id: "c", comp_cents: null, estimate_cents: 50 },
    { id: "d", comp_cents: 0, estimate_cents: null },
  ];
  assert.deepEqual(unpricedIds(cards), ["a"]);
});

test("runBulkPrice: walks every card and reports progress", async () => {
  const h = harness({ a: [], b: [] });
  const seen: string[] = [];
  const r = await runBulkPrice(["a", "b"], { ...h.deps, onProgress: (d, t) => seen.push(`${d}/${t}`) });
  assert.deepEqual(h.calls, ["a", "b"]);
  assert.equal(r.priced, 2);
  assert.deepEqual(seen, ["0/2", "1/2", "2/2"]);
});

test("runBulkPrice: busy (429) waits 3s and retries the same card", async () => {
  const h = harness({ a: [reply(429, { error: "busy" }), reply(429, { error: "busy" })], b: [] });
  const r = await runBulkPrice(["a", "b"], h.deps);
  assert.deepEqual(h.calls, ["a", "a", "a", "b"]);
  assert.deepEqual(h.waits, [BUSY_WAIT_MS, BUSY_WAIT_MS]);
  assert.equal(r.priced, 2);
  assert.equal(r.skipped.length, 0);
});

test("runBulkPrice: a card that stays busy is skipped after 5 retries and the pass goes on", async () => {
  const h = harness({ a: Array.from({ length: 10 }, () => reply(429, { error: "busy" })), b: [] });
  const r = await runBulkPrice(["a", "b"], h.deps);
  assert.equal(h.calls.filter((x) => x === "a").length, BUSY_MAX_RETRIES + 1);
  assert.equal(h.waits.length, BUSY_MAX_RETRIES);
  assert.equal(r.priced, 1);
  assert.deepEqual(r.skipped.map((s) => s.id), ["a"]);
  assert.match(r.skipped[0].note, /still busy/);
});

test("runBulkPrice: other failures skip the card without retrying; 401 aborts", async () => {
  const h = harness({ a: [reply(404, { error: "no estimate" })], b: [reply(401, { error: "Sign in first." })], c: [] });
  const r = await runBulkPrice(["a", "b", "c"], h.deps);
  assert.deepEqual(h.calls, ["a", "b"]);
  assert.deepEqual(r.skipped, [{ id: "a", note: "no estimate" }]);
  assert.equal(r.aborted, "Sign in first.");
});

test("runBulkPrice: stop ends the pass before the next request", async () => {
  const h = harness({ a: [], b: [] });
  let n = 0;
  const r = await runBulkPrice(["a", "b"], { ...h.deps, shouldStop: () => n++ >= 1 });
  assert.deepEqual(h.calls, ["a"]);
  assert.equal(r.stopped, true);
  assert.equal(r.priced, 1);
});

test("idsForMode: missing = unpriced only, all = every card regardless of comps", () => {
  const cards = [
    { id: "a", comp_cents: null, estimate_cents: null },
    { id: "b", comp_cents: 100, estimate_cents: null },
    { id: "c", comp_cents: null, estimate_cents: 50 },
  ];
  assert.deepEqual(idsForMode(cards, "missing"), ["a"]);
  assert.deepEqual(idsForMode(cards, "all"), ["a", "b", "c"]);
  assert.deepEqual(idsForMode([], "all"), []);
});
