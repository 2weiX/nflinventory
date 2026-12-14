import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_BATCH, batchTooLarge, makeRateLimiter, originAllowed } from "./mcpGuard.ts";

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
