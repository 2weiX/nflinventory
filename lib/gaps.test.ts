// Unit gaps from issue #46: a real ECDSA vector through verifySignature, grader edge cases, a double record_sale.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { verifySignature } from "./ebayDeletion.ts";
import { conditionFor, DraftError } from "./ebayDraft.ts";
import { callTool } from "./mcpTools.ts";

const cfg = { clientId: "id", clientSecret: "sec", runame: "ru", sandbox: false };

/** eBay's scheme: base64(JSON{alg, kid, signature, digest}) in x-ebay-signature; the key comes from the notification API as a bare PEM body. */
function vector(body: string, kid: string, digest = "sha1") {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const signature = createSign(digest).update(body).sign(privateKey, "base64");
  const header = Buffer.from(JSON.stringify({ alg: "ecdsa", kid, signature, digest: digest.toUpperCase() })).toString("base64");
  const pem = publicKey.export({ type: "spki", format: "pem" }) as string;
  const f = async (url: string) => {
    if (url.includes("/oauth2/token")) return Response.json({ access_token: "app" });
    if (url.includes(`/public_key/${kid}`)) return Response.json({ key: pem, digest: "SHA1" });
    return new Response("nope", { status: 404 });
  };
  return { header, f: f as unknown as typeof fetch };
}

test("verifySignature: a genuine ECDSA signature verifies; a changed body, a wrong key and garbage do not", async () => {
  const body = JSON.stringify({ notification: { data: { userId: "u" } } });
  const good = vector(body, "kid-good");
  assert.equal(await verifySignature(body, good.header, cfg, good.f), true);
  assert.equal(await verifySignature(body + " ", good.header, cfg, good.f), false);
  // a signature made by another key, presented under a kid whose published key is different
  const forged = vector(body, "kid-forged");
  const other = vector(body, "kid-other");
  const swapped = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(forged.header, "base64").toString()), kid: "kid-other" })).toString("base64");
  assert.equal(await verifySignature(body, swapped, cfg, other.f), false);
  assert.equal(await verifySignature(body, "%%%", cfg, good.f), false);
  assert.equal(await verifySignature(body, null, cfg, good.f), false);
});

test("verifySignature: an unknown kid fails closed, and is not looked up again right away", async () => {
  let lookups = 0;
  const f = (async (url: string) => {
    if (url.includes("/oauth2/token")) return Response.json({ access_token: "app" });
    lookups++;
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  const header = Buffer.from(JSON.stringify({ kid: "kid-missing", signature: "AAAA", digest: "SHA1" })).toString("base64");
  assert.equal(await verifySignature("{}", header, cfg, f), false);
  assert.equal(await verifySignature("{}", header, cfg, f), false);
  assert.equal(lookups, 1);
});

test("conditionFor: grader-only and grade-only cards are refused with plain words, unknown graders and grades too", () => {
  const code = (c: { grader: string | null; grade: string | null }) => { try { conditionFor(c); return "ok"; } catch (e) { assert.ok(e instanceof DraftError); return `${e.code}: ${e.message}`; } };
  assert.match(code({ grader: "PSA", grade: null }), /^no_grade: .*grader but no grade/);
  assert.match(code({ grader: null, grade: "9" }), /^no_grade: .*grade but no grader/);
  assert.match(code({ grader: "  ", grade: "9" }), /grade but no grader/);
  assert.match(code({ grader: "ACME", grade: "9" }), /does not know the grader "ACME"/);
  for (const bad of ["abc", "10.5", "9.25", "0", "11", "-1", "1e1"]) assert.match(code({ grader: "PSA", grade: bad }), /not a number eBay accepts/, bad);
  for (const ok of ["9", "8.5", "10", "1"]) assert.equal(code({ grader: "PSA", grade: ok }), "ok", ok);
  assert.equal(code({ grader: "psa", grade: " 9 " }), "ok"); // case and padding
  assert.equal(code({ grader: null, grade: null }), "ok");
});

test("record_sale twice: the second call is refused and writes nothing", async () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  let status = "in_stock";
  const writes: string[] = [];
  const db = {
    from(table: string) {
      const b: Record<string, unknown> = {};
      let op = "select";
      for (const m of ["select", "insert", "update", "delete", "eq", "single", "maybeSingle"]) {
        b[m] = () => { if (["insert", "update", "delete"].includes(m)) { op = m; writes.push(`${table}.${m}`); } return b; };
      }
      b.then = (resolve: (v: unknown) => unknown) => {
        let data: unknown = null;
        if (table === "cards" && op === "select") data = { id: ID, cost_cents: 1000, status };
        if (table === "sales" && op === "insert") { data = { id: "s1", card_id: ID, price_cents: 5000 }; }
        if (table === "cards" && op === "update") status = "sold";
        return Promise.resolve({ data, error: null }).then(resolve);
      };
      return b;
    },
  } as unknown as SupabaseClient;
  const first = (await callTool("record_sale", { card_id: ID, channel: "ebay", price: 50 }, db)) as { card_status: string; profit: number };
  assert.equal(first.card_status, "sold");
  assert.equal(first.profit, 40);
  const before = writes.length;
  await assert.rejects(callTool("record_sale", { card_id: ID, channel: "ebay", price: 50 }, db), /already recorded as sold/);
  assert.equal(writes.length, before, "no second sale row, no second update");
});
