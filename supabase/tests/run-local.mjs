// Runs the database tests against a throwaway in-process Postgres (PGlite): no network, no real data.
//   npm run test:db
// 1. applies supabase/migrations/*.sql in order on top of a stub of Supabase's auth schema and roles,
// 2. runs supabase/tests/rls.sql (two-user isolation, cross-user writes, claim-expression defaults),
// 3. diffs the generated checklist_cache columns (migration 0006) against lib/entry.ts cardKey/parseSetLabel (#23).
// Exits non-zero on any failure. For a check against the real project use a Supabase branch and psql instead.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cardKey, parseSetLabel } from "../../lib/entry.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const db = new PGlite();

await db.exec(`
create role anon nologin; create role authenticated nologin; create role service_role nologin; create role nfl_mcp nologin;
create schema auth;
create table auth.users (id uuid primary key, instance_id uuid, aud text, role text, email text);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(current_setting('request.jwt.claim.sub', true), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'), '')::uuid $$;
grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
grant usage on schema public to authenticated;
`);
for (const f of readdirSync(`${root}supabase/migrations`).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort()) {
  try {
    await db.exec(readFileSync(`${root}supabase/migrations/${f}`, "utf8"));
    console.log("applied", f);
  } catch (e) {
    console.error("FAILED", f, e.message);
    process.exit(1);
  }
}
await db.exec(`grant all on all tables in schema public to authenticated; grant all on all sequences in schema public to authenticated;`);
if (process.env.BREAK_RLS) await db.exec("alter table public.cards disable row level security"); // proves the test can fail

try {
  await db.exec(readFileSync(`${root}supabase/tests/rls.sql`, "utf8"));
  console.log("rls.sql: PASSED");
} catch (e) {
  console.error("rls.sql FAILED:", e.message);
  process.exit(2);
}

// ---- #23: the SQL generated columns must agree with the JS the app uses ---------------------------------
const nums = ["7", "007", "#12", " 7 ", "A-1", "0", "00", "BC 12", "T-100", "1 2", "\t5", "٣", "No. 5", "R-12", "0A", "#007", "\u00a07", "7\u2003", "\u30007", "1\u00a02"];
const labels = ["2026 Topps Chrome", "1990 Panini Score", "Topps 2026", "2026 Upper Deck SP", "Donruss Optic", "2026Panini", "20266 Topps", "2026-27 Leaf", "Fleer", "Scorecard 2025", "topps heritage 2026", "2026 Bowman University"];
await db.exec("begin; insert into auth.users (id) values ('dddddddd-0000-4000-8000-00000000000d');");
let bad = 0;
for (const card_no of nums) {
  for (const set_label of labels) {
    const { rows } = await db.query(
      "insert into public.checklist_cache (user_id, set_key, set_label, card_no, player_names) values ('dddddddd-0000-4000-8000-00000000000d','k',$1,$2,'p') returning card_key, year, brand",
      [set_label, card_no],
    );
    const sql = rows[0];
    const js = parseSetLabel(set_label);
    if (sql.card_key !== cardKey(card_no) || (sql.year ?? null) !== (js.year ?? null) || (sql.brand ?? null) !== (js.brand ?? null)) {
      bad++;
      console.error("PARITY MISMATCH", JSON.stringify({ card_no, set_label, sql, js: { card_key: cardKey(card_no), ...js } }));
    }
  }
}
await db.exec("rollback;");
if (bad) { console.error(`parity: ${bad} mismatches`); process.exit(3); }
console.log(`parity: ${nums.length * labels.length} combinations agree`);
