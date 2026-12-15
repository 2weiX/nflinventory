// Parity between lib/entry.ts (cardKey, parseSetLabel) and the generated columns of migration 0006
// (checklist_cache.card_key / year / brand). The two must agree or the app and the database look up different keys.
//
// Two layers:
//  1. Always: the shared cases below, with the values Postgres produced for them (pinned from a real run of the
//     0006 expressions), must equal what the JS functions return.
//  2. When RLS_TEST_DB_URL points at a Postgres (needs psql): the same cases are evaluated by THAT database with the
//     0006 expressions and compared live, so a locale or version difference shows up as a failure.
//
// Deliberately NOT in the shared set: whitespace and case beyond ASCII. JS `\s` matches U+00A0, U+FEFF, U+3000;
// Postgres `\s` follows the database locale (the build checked did not match them), and JS toLowerCase("İ") is two
// code points where Postgres lower() gives one character. Real checklist data is ASCII; the divergence is pinned below
// so nobody mistakes it for parity.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cardKey, parseSetLabel } from "./entry.ts";

// [input, card_key, year, brand] as computed by the 0006 expressions
const SHARED: [string, string, number | null, string | null][] = [
  ["007", "7", null, null], ["#7", "7", null, null], ["# 7", "7", null, null], ["  12 a", "12a", null, null], ["1 2", "12", null, null],
  ["000", "0", null, null], ["0", "0", null, null], ["A-0012", "a-0012", null, null], ["#007b", "7b", null, null], ["##7", "#7", null, null],
  ["#", "", null, null], ["", "", null, null], ["\t7\n", "7", null, null], ["00 7", "7", null, null], ["0 7", "7", null, null],
  ["2026 Topps Chrome", "2026toppschrome", 2026, "Topps"], ["2026 TOPPS", "2026topps", 2026, "Topps"], ["1989 Upper Deck", "1989upperdeck", 1989, "Upper Deck"],
  ["2026 Upper  Deck", "2026upperdeck", 2026, null], // two spaces: the brand pattern wants exactly one
  ["Topps2026", "topps2026", null, "Topps"], ["20267 Topps", "20267topps", null, "Topps"], ["1899 Topps", "1899topps", null, "Topps"],
  ["2026-Topps", "2026-topps", 2026, "Topps"], ["2026 Toppsé", "2026toppsé", 2026, "Topps"], ["2026 Topps1", "2026topps1", 2026, "Topps"],
  ["2026 Topps_Chrome", "2026topps_chrome", 2026, "Topps"], ["2026 Panini Donruss", "2026paninidonruss", 2026, "Panini"], ["2026 Score-Fleer", "2026score-fleer", 2026, "Score"],
  ["2026 Leafy", "2026leafy", 2026, null], ["2026 Bowman's", "2026bowman's", 2026, "Bowman"],
  [" 2026 Topps Chrome", "2026toppschrome", null, "Topps"], // leading space: the database does not trim, so there is no year
  [" 7", "7", null, null], ["7 ", "7", null, null],
];

test("cardKey / parseSetLabel agree with the 0006 expressions on the shared cases", () => {
  for (const [input, key, year, brand] of SHARED) {
    assert.equal(cardKey(input), key, `cardKey(${JSON.stringify(input)})`);
    assert.deepEqual(parseSetLabel(input), { year, brand }, `parseSetLabel(${JSON.stringify(input)})`);
  }
});

test("known divergence, pinned: exotic whitespace and non-ASCII case are not part of the parity promise", () => {
  assert.equal(cardKey(" 7"), "7", "JS strips NBSP (Postgres \\s depends on the locale)");
  assert.equal(cardKey("　 7"), "7");
  assert.notEqual(cardKey("İ"), "i", "JS lower() of dotted capital I is two code points");
});

const URL_ = process.env.RLS_TEST_DB_URL;
const hasPsql = !!URL_ && spawnSync("psql", ["--version"]).status === 0;

test("live diff: the connected database computes the same keys, years and brands", { skip: hasPsql ? false : "set RLS_TEST_DB_URL (and have psql) to diff against a real database" }, () => {
  const lit = (s: string) => `'${s.replace(/'/g, "''").replace(/\\/g, "\\\\")}'`.replace(/\n/g, "' || chr(10) || '").replace(/\t/g, "' || chr(9) || '");
  const rows = SHARED.map(([s]) => `(${lit(s)})`).join(",");
  const sql = `select s, regexp_replace(regexp_replace(regexp_replace(lower(s), '^#', ''), '\\s+', '', 'g'), '^0+(?=\\d)', ''),
    coalesce(substring(s from '^((?:19|20)[0-9]{2})(?![0-9])'), ''),
    case when s ~* '(^|[^a-z])upper deck([^a-z]|$)' then 'Upper Deck' when s ~* '(^|[^a-z])topps([^a-z]|$)' then 'Topps' when s ~* '(^|[^a-z])panini([^a-z]|$)' then 'Panini'
      when s ~* '(^|[^a-z])donruss([^a-z]|$)' then 'Donruss' when s ~* '(^|[^a-z])bowman([^a-z]|$)' then 'Bowman' when s ~* '(^|[^a-z])leaf([^a-z]|$)' then 'Leaf'
      when s ~* '(^|[^a-z])score([^a-z]|$)' then 'Score' when s ~* '(^|[^a-z])fleer([^a-z]|$)' then 'Fleer' else '' end
    from (values ${rows}) t(s)`;
  const r = spawnSync("psql", [URL_!, "-v", "ON_ERROR_STOP=1", "-At", "-F", "\u001f", "-c", sql], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const got = r.stdout.split("\n").filter((l) => l !== "" || false);
  // multi-line outputs (the tab/newline case) make line splitting unreliable: compare per case by key instead
  for (const [input, key, year, brand] of SHARED) {
    if (/[\t\n]/.test(input)) continue;
    const line = got.find((l) => l.startsWith(`${input}\u001f`));
    assert.ok(line, `no row for ${JSON.stringify(input)}`);
    const [, k, y, b] = line!.split("\u001f");
    assert.deepEqual([k, y, b], [key, year === null ? "" : String(year), brand ?? ""], `database disagrees on ${JSON.stringify(input)}`);
  }
});
