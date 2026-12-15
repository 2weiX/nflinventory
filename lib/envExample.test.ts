// .env.example is the documented env surface: every variable the app reads is listed, and nothing listed is dead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = `${dir}/${n}`;
  return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
});
const source = ["app", "lib", "components"].flatMap((d) => files(`${ROOT}${d}`)).concat(`${ROOT}next.config.ts`);
const read = new Set(source.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\b(?:process\.env|env)\.([A-Z][A-Z0-9_]{3,})/g)].map((m) => m[1])));
const NOT_CONFIG = new Set(["NODE_ENV", "PATH", "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"]); // set by the runtime or by us, not by the owner
const listed = new Set([...readFileSync(`${ROOT}.env.example`, "utf8").matchAll(/^#?\s*([A-Z][A-Z0-9_]{3,})=/gm)].map((m) => m[1]));

test(".env.example lists every variable the code reads", () => {
  const missing = [...read].filter((v) => !NOT_CONFIG.has(v) && !listed.has(v));
  assert.deepEqual(missing, []);
});

test(".env.example lists nothing the code never reads (RLS_TEST_DB_URL belongs to the database tests; CROPSHEET_PYTHON is read through an injected env in lib/sheetSplit.ts)", () => {
  const dead = [...listed].filter((v) => !read.has(v) && v !== "RLS_TEST_DB_URL" && v !== "CROPSHEET_PYTHON");
  assert.deepEqual(dead, []);
});

test("no tracked source file hard-codes a home directory", () => {
  const self = fileURLToPath(import.meta.url);
  const bad = [...source, ...["bin/hermes-round.sh", "bin/claude-round.sh", "bin/chatgpt-round.sh", "bin/numes-round.sh"].map((f) => `${ROOT}${f}`)]
    .filter((f) => f !== self && /\/home\/[a-z]+\//.test(readFileSync(f, "utf8")));
  assert.deepEqual(bad.map((f) => f.slice(ROOT.length)), []);
});
