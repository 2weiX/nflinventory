import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Candidate } from "./ebayCatalog.ts";
import { CandidateRow } from "./ebayCandidateRow.ts";
import { confirmCandidate, listingNote, withListingNote } from "./ebayConfirm.ts";

type Row = { id: string; notes: string | null; ebay_epid: string | null; ebay_catalog_title?: string };

/** A tiny in-memory stand-in for the cards table that honours `.in/.eq/.is(null)` and `.select()`. */
function fakeDb(rows: Row[]) {
  const from = () => {
    let patch: Record<string, unknown> | null = null;
    const f: Array<(r: Row) => boolean> = [];
    const q = {
      update: (p: Record<string, unknown>) => { patch = p; return q; },
      select: (_cols?: string) => (patch ? q : q),
      in: (_c: string, ids: string[]) => { f.push((r) => ids.includes(r.id)); return q; },
      eq: (_c: string, v: string) => { f.push((r) => r.id === v); return q; },
      is: (_c: string, _v: null) => { f.push((r) => r.ebay_epid === null); return q; },
      then: (res: (v: unknown) => void) => {
        const hit = rows.filter((r) => f.every((x) => x(r)));
        if (patch) hit.forEach((r) => Object.assign(r, patch));
        res({ data: hit.map((r) => ({ ...r })), error: null });
      },
    };
    return q;
  };
  return { from } as unknown as SupabaseClient;
}

test("withListingNote sets empty notes and appends to existing ones", () => {
  assert.equal(withListingNote(null, "2026-12-18"), listingNote("2026-12-18"));
  assert.equal(withListingNote("  ", "2026-12-18"), listingNote("2026-12-18"));
  assert.equal(withListingNote("bought at show", "2026-12-18"), `bought at show\n${listingNote("2026-12-18")}`);
  assert.match(listingNote("2026-12-18"), /^ePID confirmed from an eBay listing, not from the catalog - 2026-12-18$/);
});

test("an unresolved candidate can be confirmed and marks the notes, keeping existing ones", async () => {
  const rows: Row[] = [{ id: "a", notes: "mine", ebay_epid: null }, { id: "b", notes: null, ebay_epid: null }];
  const r = await confirmCandidate(fakeDb(rows), "a", ["b"], { epid: "111", title: "T", unresolved: "no" }, "2026-12-18");
  assert.deepEqual(r, { ok: true });
  assert.equal(rows[0].ebay_epid, "111");
  assert.equal(rows[0].notes, `mine\n${listingNote("2026-12-18")}`);
  assert.equal(rows[1].notes, listingNote("2026-12-18"));
});

test("a resolved candidate is confirmed with no note and notes untouched", async () => {
  const rows: Row[] = [{ id: "a", notes: "mine", ebay_epid: null }];
  const r = await confirmCandidate(fakeDb(rows), "a", [], { epid: "222", title: "T2" }, "2026-12-18");
  assert.deepEqual(r, { ok: true });
  assert.equal(rows[0].ebay_epid, "222");
  assert.equal(rows[0].ebay_catalog_title, "T2");
  assert.equal(rows[0].notes, "mine");
});

test("a card that already has an ePID is not overwritten, resolved or not", async () => {
  for (const unresolved of [undefined, "no"]) {
    const rows: Row[] = [{ id: "a", notes: "n", ebay_epid: "old" }];
    const r = await confirmCandidate(fakeDb(rows), "a", [], { epid: "333", title: "T", unresolved });
    assert.equal(r.ok, false);
    assert.equal(rows[0].ebay_epid, "old");
    assert.equal(rows[0].notes, "n");
  }
});

function find(node: unknown, pred: (e: { type: unknown; props: Record<string, unknown> }) => boolean): { type: unknown; props: Record<string, unknown> } | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const n of node) { const r = find(n, pred); if (r) return r; } return null; }
  const e = node as { type: unknown; props: Record<string, unknown> };
  if (pred(e)) return e;
  return find(e.props?.children, pred);
}

const cand = (o: Partial<Candidate> = {}): Candidate => ({ epid: "444", title: "Listing title", aspects: [], source: "browse", url: "https://x/y", image: "https://img/p.jpg", score: 1, hits: [], ...o });

test("an unresolved candidate row shows its photo and a usable (from listing) button; clicking saves the listing note", async () => {
  const c = cand({ unresolved: "The eBay catalog did not return this product" });
  const clicked: Candidate[] = [];
  const row = CandidateRow({ c, saving: false, busy: false, onConfirm: (x) => clicked.push(x) });
  const img = find(row, (e) => e.type === "img");
  assert.equal(img?.props.src, "https://img/p.jpg", "the listing photo is rendered");
  assert.ok(find(row, (e) => e.type === "p" && e.props.children === "Listing title"), "the title stays visible");
  assert.ok(find(row, (e) => e.type === "a" && e.props.href === "https://x/y"), "the listing link stays");
  const note = find(row, (e) => e.type === "p" && e.props.children === c.unresolved);
  assert.ok(note, "the amber note stays");
  const btn = find(row, (e) => e.type === "button");
  assert.ok(btn);
  assert.equal(btn.props.children, "Use this ePID (from listing)");
  assert.equal(btn.props.disabled, false);
  (btn.props.onClick as () => void)();
  assert.deepEqual(clicked, [c]);
  const rows: Row[] = [{ id: "a", notes: "mine", ebay_epid: null }];
  assert.deepEqual(await confirmCandidate(fakeDb(rows), "a", [], clicked[0], "2026-12-18"), { ok: true });
  assert.equal(rows[0].ebay_epid, "444");
  assert.equal(rows[0].notes, `mine\n${listingNote("2026-12-18")}`);
});

test("a resolved candidate row keeps the plain label, and a missing photo renders no img", () => {
  const row = CandidateRow({ c: cand({ source: "catalog", image: null }), saving: false, busy: false, onConfirm: () => {} });
  assert.equal(find(row, (e) => e.type === "button")?.props.children, "Use this ePID");
  assert.equal(find(row, (e) => e.type === "img"), null);
  assert.equal(find(CandidateRow({ c: cand(), saving: true, busy: true, onConfirm: () => {} }), (e) => e.type === "button")?.props.disabled, true);
});
