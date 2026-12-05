import { test } from "node:test";
import assert from "node:assert/strict";
import { authHashError, isPublicPath } from "./authHash.ts";

test("authHashError: expired link, other error, no error", () => {
  const expired = authHashError("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
  assert.match(expired ?? "", /expired or was already used/);
  assert.match(authHashError("#error=server_error&error_description=Boom") ?? "", /Boom/);
  assert.equal(authHashError("#access_token=abc&type=recovery"), null);
  assert.equal(authHashError(""), null);
});

test("isPublicPath: login and reset only", () => {
  assert.ok(isPublicPath("/login") && isPublicPath("/auth/reset"));
  assert.ok(!isPublicPath("/") && !isPublicPath("/auth/reset/x"));
});
