import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_BATCH, batchTooLarge, isScanCall, makeRateLimiter, originAllowed, readTextCapped, MAX_BODY_BYTES } from "./mcpGuard.ts";

test("origin: no header passes, own origin passes, a foreign origin is refused", () => {
  const u = "https://nflinventory-weld.vercel.app/api/mcp";
  assert.equal(originAllowed(null, u), true);
  assert.equal(originAllowed("https://nflinventory-weld.vercel.app", u), true);
  assert.equal(originAllowed("https://evil.example", u), false);
  assert.equal(originAllowed("http://127.0.0.1:3000", u), false);
  assert.equal(originAllowed("https://claude.ai", u, "https://claude.ai/, https://x.test"), true);
  assert.equal(originAllowed("null", u), false);
  assert.equal(originAllowed("https://a.b", "not a url"), false);
});

test("batch limit: 20 is fine, 21 is refused", () => {
  assert.equal(batchTooLarge(MAX_BATCH), false);
  assert.equal(batchTooLarge(MAX_BATCH + 1), true);
});

test("rate limiter: per key, fixed window, resets", () => {
  const allow = makeRateLimiter(3, 1000);
  assert.deepEqual([1, 2, 3, 4].map(() => allow("u1", 0)), [true, true, true, false]);
  assert.equal(allow("u2", 0), true);
  assert.equal(allow("u1", 999), false);
  assert.equal(allow("u1", 1000), true);
});

const streamOf = (...parts: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  });

test("readTextCapped counts bytes: a chunked multi-byte body under 256K characters but over 256K bytes is refused", async () => {
  const enc = new TextEncoder();
  const euro = enc.encode("€".repeat(100_000)); // 100k chars, 300k bytes
  assert.ok(euro.byteLength > MAX_BODY_BYTES && "€".repeat(100_000).length < MAX_BODY_BYTES);
  const half = euro.byteLength / 2;
  assert.equal(await readTextCapped(streamOf(euro.slice(0, half), euro.slice(half))), null);
});

test("readTextCapped returns small bodies intact, including multi-byte characters split across chunks", async () => {
  const bytes = new TextEncoder().encode('{"a":"€"}');
  assert.deepEqual(await readTextCapped(streamOf(bytes.slice(0, 7), bytes.slice(7))), { text: '{"a":"€"}', bytes: bytes.byteLength });
  assert.deepEqual(await readTextCapped(null), { text: "", bytes: 0 });
  assert.equal(await readTextCapped(streamOf(new Uint8Array(10)), 10) !== null, true);
  assert.equal(await readTextCapped(streamOf(new Uint8Array(11)), 10), null);
});

test("isScanCall: only a single tools/call of scan_card", () => {
  assert.equal(isScanCall({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "scan_card" } }), true);
  assert.equal(isScanCall({ method: "tools/call", params: { name: "add_card" } }), false);
  assert.equal(isScanCall([{ method: "tools/call", params: { name: "scan_card" } }]), false);
  assert.equal(isScanCall(null), false);
});
