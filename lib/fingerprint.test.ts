import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleFingerprint } from "./fingerprint.ts";

const env = { EBAY_TOKEN_ENCRYPTION_KEY: "k", EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "s" };

describe("the fingerprint debug route is gated", () => {
  it("401s with no Authorization header and never calls getUser", async () => {
    let called = 0;
    const { status, json } = await handleFingerprint("", { env, getUser: async () => { called++; return "u"; } });
    assert.equal(status, 401);
    assert.deepEqual(json, { error: "Not signed in." });
    assert.equal(called, 0);
  });

  it("401s when the token resolves to no user, or the lookup throws", async () => {
    assert.equal((await handleFingerprint("Bearer bad", { env, getUser: async () => null })).status, 401);
    assert.equal((await handleFingerprint("Bearer bad", { env, getUser: async () => { throw new Error("x"); } })).status, 401);
  });

  it("a signed-in user gets hash prefixes, MISSING for unset names", async () => {
    const { status, json } = await handleFingerprint("Bearer ok", { env, getUser: async () => "u" });
    assert.equal(status, 200);
    assert.match(json.EBAY_CLIENT_ID, /^[0-9a-f]{12}$/);
    assert.equal(json.EBAY_RUNAME, "MISSING");
  });
});
