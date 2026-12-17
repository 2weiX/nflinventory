// The database guards. Two layers:
//  - always runs: a static read of supabase/migrations/ (every table with a user_id has RLS on and a policy; every
//    card_id foreign key also pins the owner; every user_id default is the claim expression);
//  - runs when RLS_TEST_DB_URL is set and psql is installed: supabase/tests/rls.sql against that database, in a
//    transaction that is rolled back, and a mutation run proving the test goes RED when a policy is dropped.
//    Outside CI without a database these are skipped; in CI (process.env.CI set) a missing database or psql FAILS,
//    so a green CI run can never mean "zero SQL executed".
// See supabase/tests/README.md.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const migrations = readdirSync(`${ROOT}supabase/migrations`).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort()
  .map((f) => ({ f, sql: readFileSync(`${ROOT}supabase/migrations/${f}`, "utf8") }));
const all = migrations.map((m) => m.sql.replace(/--.*$/gm, "")).join("\n");

/** Tables created with a user_id column, with their CREATE TABLE body. */
const tables = [...all.matchAll(/create table (?:public\.)?(\w+)\s*\(([\s\S]*?)\n\);/gi)].map((m) => ({ name: m[1], body: m[2] })).filter((t) => /\buser_id\b/.test(t.body));

test("the migrations create the tables this test knows about", () => {
  assert.deepEqual(tables.map((t) => t.name).sort(),
    ["board_buys", "board_requests", "board_spots", "boards", "card_values", "cards", "checklist_cache", "ebay_alerts", "ebay_comps_cache", "ebay_oauth_states", "ebay_tokens", "import_batches", "listings", "lot_cards", "lots", "sales"]);
});

test("static: every table with a user_id enables row level security and has a policy", () => {
  for (const { name } of tables) {
    assert.match(all, new RegExp(`alter table (?:public\\.)?${name}\\s+enable row level security`, "i"), `${name}: RLS is not enabled`);
    assert.match(all, new RegExp(`create policy [^;]*?\\bon (?:public\\.)?${name}\\b`, "i"), `${name}: no policy`);
  }
});

test("static: every card_id foreign key also pins the owner (composite (card_id, user_id) FK, migration 0014)", () => {
  const withCardFk = tables.filter((t) => /card_id\s+uuid[^,]*references (?:public\.)?cards\s*\(id\)/i.test(t.body)).map((t) => t.name).sort();
  assert.deepEqual(withCardFk, ["card_values", "ebay_comps_cache", "listings", "lot_cards", "sales"]);
  const m13 = migrations.find((m) => m.f.startsWith("0014"))!.sql;
  for (const t of withCardFk) {
    assert.match(m13, new RegExp(`alter table public\\.${t}\\s+add constraint \\w+\\s+foreign key \\(card_id, user_id\\) references public\\.cards \\(id, user_id\\)`, "i"), `${t}: no composite FK`);
  }
  assert.match(m13, /alter table public\.cards add constraint cards_id_user_key unique \(id, user_id\)/i);
});

test("static: every user_id default is the claim expression after 0014, not auth.uid()", () => {
  const m13 = migrations.find((m) => m.f.startsWith("0014"))!.sql;
  const bornAfter0014 = ["board_buys", "board_requests", "board_spots", "boards"]; // created with the claim default (0016)
  for (const { name, body } of tables) {
    if (bornAfter0014.includes(name)) {
      assert.match(body, /user_id uuid not null default public\.request_user_id\(\)/i, `${name}: created without the claim default`);
      continue;
    }
    assert.match(m13, new RegExp(`alter table public\\.${name}\\s+alter column user_id set default public\\.request_user_id\\(\\)`, "i"), `${name}: default not switched`);
  }
  assert.match(m13, /current_setting\('request\.jwt\.claim\.sub', true\)/);
  assert.match(m13, /current_setting\('request\.jwt\.claims', true\)/);
});

test("static: policies never fall back to a function custom roles cannot call", () => {
  // 0001/0004/0003/0005 used auth.uid(); 0007 and 0008 replaced every one of them
  const final = migrations.filter((m) => /^000[78]/.test(m.f)).map((m) => m.sql).join("\n");
  for (const p of ["own rows", "card_values_owner", "own checklist cache", "ebay_comps_cache_owner"]) {
    assert.match(final, new RegExp(`alter policy "?${p}"? on`, "i"), `${p} was never rewritten`);
  }
});

const URL_ = process.env.RLS_TEST_DB_URL;
const hasPsql = !!URL_ && spawnSync("psql", ["--version"]).status === 0;
const inCI = !!process.env.CI;
const skip = hasPsql || inCI ? false : "set RLS_TEST_DB_URL (a database with migrations applied) and install psql to run the live RLS test";
const run = (sql: string) => spawnSync("psql", [URL_!, "-v", "ON_ERROR_STOP=1", "-q", "-f", "-"], { input: sql, encoding: "utf8" });
const script = readFileSync(`${ROOT}supabase/tests/rls.sql`, "utf8");

test("live: in CI the database and psql are configured (the live tests never skip there)", { skip: inCI ? false : "not in CI" }, () => {
  assert.ok(URL_, "CI is set but RLS_TEST_DB_URL is not: the live RLS tests would execute zero SQL. Point it at the postgres service (see .github/workflows/ci.yml)");
  assert.ok(hasPsql, "CI is set and RLS_TEST_DB_URL is set, but psql is not installed: the live RLS tests cannot run");
});

test("live: rls.sql passes against the database", { skip }, () => {
  const r = run(script);
  assert.equal(r.status, 0, r.stderr);
});

test("live: the test goes RED when a policy is dropped, RLS is switched off, or the owner FK is removed", { skip }, () => {
  // each mutation runs inside the same transaction the script rolls back, so nothing persists
  for (const mutation of [
    `drop policy "own rows" on public.cards;`,
    `drop policy "own rows" on public.sales;`,
    `alter table public.lots disable row level security;`,
    `alter table public.sales drop constraint sales_card_owner_fkey;`,
    `alter table public.boards disable row level security;`,
    `create policy leak on public.ebay_oauth_states for select to authenticated using (true);`,
    `create policy leak on public.boards for insert to authenticated with check (true);`,
    `drop policy "owner reads alerts" on public.ebay_alerts;`,
  ]) {
    const r = run(`begin;\n${mutation}\n${script}`);
    assert.notEqual(r.status, 0, `rls.sql stayed green after: ${mutation}`);
  }
});
