import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the header renders the package.json version, not a hardcoded one", () => {
  const src = readFileSync(new URL("../components/AuthGate.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /v\d+\.\d+\.\d+/, "no literal version in the header");
  assert.match(src, /from "\.\.\/package\.json"/);
  assert.match(src, /v\{version\}/);
});
