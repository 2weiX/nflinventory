// S12: find eBay catalog ePID candidates for a card that has none. Lookup only: nothing here writes to the card.
// The owner confirms a candidate in the UI; only then is cards.ebay_epid set. Runs with the caller's USER token
// (the app token is refused by the Catalog API, see docs/EBAY_SANDBOX.md).
//   1. Catalog product_summary/search (expect 204/no match for most trading cards)
//   2. Browse item_summary/search with a checklist-built keyword query - the workhorse; its listings carry an epid
// Candidates are ranked by how much of the card's identity their title carries.

import type { SupabaseClient } from "@supabase/supabase-js";
import { apiBase } from "./ebayAuth.ts";
import type { EbayEnv, FetchLike } from "./ebayAuth.ts";
import { connection, DraftError, ebayFetch, type Sleep } from "./ebayDraft.ts";
import { findParallel } from "./parallels.ts";
import type { CardDraft } from "./importer.ts";

export const CATALOG_SCOPE = "https://api.ebay.com/oauth/api_scope";
const CATEGORY_ID = "261328";
const MAX_CANDIDATES = 8;

export type Aspect = { name: string; values: string[] };
export type Candidate = {
  epid: string;
  title: string;
  aspects: Aspect[];
  source: "catalog" | "browse";
  /** One listing that carries this epid, so the owner can eyeball it. */
  url: string | null;
  /** The listing's (or product's) photo, so the owner can judge the match by eye. */
  image?: string | null;
  score: number;
  /** Plain-words reasons the score is what it is. */
  hits: string[];
  /** Set when product/{epid} did not resolve: the candidate is shown but must not be confirmable. */
  unresolved?: string;
};
export type LookupResult = { candidates: Candidate[]; queries: string[]; notes: string[]; warnings: string[] };

type Identity = Pick<CardDraft, "year" | "brand" | "set_name" | "subset" | "card_number" | "player_names" | "parallel" | "serial_to" | "is_rookie" | "is_auto">;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The names eBay listings use for this parallel: the table's ebay spellings, else the card's own words. */
export function ebayParallelNames(parallel: string | null | undefined): string[] {
  if (!parallel || /^(base|none)$/i.test(parallel.trim())) return [];
  const entry = findParallel(parallel);
  return [...new Set([...(entry?.names.ebay ?? []), parallel.trim()])];
}

/** Keyword queries, most specific first. */
export function buildQueries(c: Identity): string[] {
  const join = (...p: (string | number | null | undefined | false)[]) => p.filter((x) => x !== null && x !== undefined && x !== false && String(x).trim() !== "").join(" ");
  const par = ebayParallelNames(c.parallel)[0];
  const flags = [c.is_auto && "auto", c.is_rookie && "rookie"];
  const full = join(c.year, c.brand, c.set_name, c.subset, c.player_names, c.card_number && `#${c.card_number}`, par, c.serial_to && `/${c.serial_to}`, ...flags);
  const loose = join(c.year, c.brand, c.set_name, c.player_names, par, ...flags);
  return [...new Set([full, loose])].filter(Boolean);
}

/** How well a listing/product title matches the card. Pure. */
export function scoreTitle(title: string, c: Identity): { score: number; hits: string[] } {
  const t = ` ${norm(title)} `;
  const has = (w: string | number | null | undefined) => !!w && t.includes(` ${norm(String(w))} `);
  const hits: string[] = [];
  let score = 0;
  const add = (ok: boolean, pts: number, label: string) => { if (ok) { score += pts; hits.push(label); } };
  const words = norm(c.player_names).split(" ").filter(Boolean);
  add(words.length > 0 && words.every((w) => has(w)), 3, "player");
  add(has(c.card_number), 3, "card #");
  add(has(c.year), 1, "year");
  add(has(c.set_name), 2, "set");
  const pars = ebayParallelNames(c.parallel);
  if (pars.length) add(pars.some((p) => has(p)), 3, "parallel");
  else if (/\b(refractor|prizm|gold|silver|holo|auto)\b/.test(t) && !c.is_auto) score -= 2; // base card, title says parallel
  add(!!c.serial_to && (t.includes(` ${c.serial_to} `) || has(`/${c.serial_to}`)), 1, `/${c.serial_to}`);
  if (c.is_auto) add(/\bauto/.test(t), 1, "auto");
  if (c.is_rookie) add(/\b(rc|rookie)\b/.test(t), 1, "rookie");
  return { score, hits };
}

type RawAspects = { localizedName?: string; localizedValues?: string[] }[] | undefined;
const toAspects = (a: RawAspects): Aspect[] =>
  (a ?? []).filter((x) => x?.localizedName && Array.isArray(x.localizedValues)).map((x) => ({ name: x.localizedName!, values: x.localizedValues! }));

type Ctx = { base: string; headers: Record<string, string>; f: FetchLike; sleep?: Sleep };
const get = (ctx: Ctx, path: string, allow404 = false) =>
  ebayFetch(`${ctx.base}${path}`, { method: "GET", headers: ctx.headers }, ctx.f, ctx.sleep, { allow404 });

/** Catalog product search. A 204 (authorized, nothing matched) is an empty answer, not an error. */
export async function catalogSearch(ctx: Ctx, q: string, c: Identity): Promise<Candidate[]> {
  const r = await get(ctx, `/commerce/catalog/v1_beta/product_summary/search?q=${encodeURIComponent(q)}&limit=10`);
  const rows = (r.body as { productSummaries?: { epid?: string; title?: string; aspects?: RawAspects; productWebUrl?: string; image?: { imageUrl?: string } }[] } | null)?.productSummaries ?? [];
  return rows.filter((p) => p?.epid && p.title).map((p) => ({
    epid: p.epid!, title: p.title!, aspects: toAspects(p.aspects), source: "catalog" as const, url: p.productWebUrl ?? `https://www.ebay.com/p/${p.epid}`, image: p.image?.imageUrl ?? null,
    ...scoreTitle(p.title!, c),
  }));
}

/** Browse keyword search. Listings that carry an epid become candidates (one per epid); the rest cannot be assigned. */
export async function browseSearch(ctx: Ctx, q: string, c: Identity): Promise<{ candidates: Candidate[]; noEpid: number }> {
  const r = await get(ctx, `/buy/browse/v1/item_summary/search?q=${encodeURIComponent(q)}&category_ids=${CATEGORY_ID}&limit=50`);
  const items = (r.body as { itemSummaries?: { epid?: string; title?: string; itemWebUrl?: string; image?: { imageUrl?: string } }[] } | null)?.itemSummaries ?? [];
  const byEpid = new Map<string, Candidate>();
  let noEpid = 0;
  for (const it of items) {
    if (!it?.title) continue;
    if (!it.epid || !/^\d+$/.test(it.epid)) { noEpid++; continue; }
    const s = scoreTitle(it.title, c);
    const prev = byEpid.get(it.epid);
    if (!prev || s.score > prev.score) byEpid.set(it.epid, { epid: it.epid, title: it.title, aspects: [], source: "browse", url: it.itemWebUrl ?? null, image: it.image?.imageUrl ?? null, ...s });
  }
  return { candidates: [...byEpid.values()], noEpid };
}

/** The catalog's own title and aspects for an epid; null when the catalog does not answer for it. */
export async function resolveProduct(ctx: Ctx, epid: string): Promise<{ title: string; aspects: Aspect[] } | null> {
  try {
    const r = await get(ctx, `/commerce/catalog/v1_beta/product/${encodeURIComponent(epid)}`, true);
    const b = r.body as { title?: string; aspects?: RawAspects } | null;
    return r.status === 404 || !b?.title ? null : { title: b.title, aspects: toAspects(b.aspects) };
  } catch {
    return null; // best effort: the listing's own title stays
  }
}

/** Merge, rank, keep the best. Same epid from two sources keeps the better-described one. */
export function rankCandidates(all: Candidate[]): Candidate[] {
  const by = new Map<string, Candidate>();
  for (const c of all) {
    const prev = by.get(c.epid);
    if (!prev || c.source === "catalog" || (prev.source !== "catalog" && c.score > prev.score)) by.set(c.epid, prev && c.source === "catalog" ? { ...c, image: c.image ?? prev.image ?? null, score: Math.max(c.score, prev.score), hits: c.hits.length >= prev.hits.length ? c.hits : prev.hits } : c);
  }
  return [...by.values()].sort((a, b) => b.score - a.score).slice(0, MAX_CANDIDATES);
}

type Deps = { db: SupabaseClient; env: EbayEnv; fetch?: FetchLike; sleep?: Sleep };

/** Candidates for one card. Read-only on eBay and on the database; the caller confirms any assignment. */
export async function lookupCandidates(cardId: string, userId: string, deps: Deps): Promise<LookupResult> {
  const { data: card, error } = await deps.db.from("cards").select("*").eq("id", cardId).maybeSingle();
  if (error) throw new DraftError("save_failed", error.message);
  if (!card) throw new DraftError("not_found", "Card not found.");
  const c = card as CardDraft;
  const conn = await connection(userId, deps);
  const ctx: Ctx = {
    base: apiBase(conn.cfg),
    headers: { authorization: `Bearer ${await conn.access([CATALOG_SCOPE])}`, "x-ebay-c-marketplace-id": "EBAY_US", accept: "application/json" },
    f: conn.f, sleep: deps.sleep,
  };
  const queries = buildQueries(c);
  const notes: string[] = [];
  const found: Candidate[] = [];
  let catalogFailed = false;

  try {
    found.push(...(await catalogSearch(ctx, queries[0], c)));
  } catch (e) {
    // A dead token (401) is a reconnect problem the user must see. A 403 is eBay refusing the Catalog API itself (C021).
    if (e instanceof DraftError && e.ebayStatus === 401) throw e;
    catalogFailed = true;
    notes.push(e instanceof DraftError && e.ebayStatus === 403
      ? "The eBay Catalog API refused access (eBay-side); candidates come from keyword search."
      : "The eBay catalog did not answer; keyword search was used instead.");
  }
  if (!found.length && !catalogFailed) notes.push("The eBay catalog has no product for this card (common for trading cards); candidates come from listings.");

  let noEpid = 0;
  for (const q of queries) {
    const r = await browseSearch(ctx, q, c);
    noEpid += r.noEpid;
    found.push(...r.candidates);
    if (r.candidates.some((x) => x.score >= 8)) break; // a strong hit: the looser query adds only noise
  }
  const ranked = rankCandidates(found);
  // The catalog's own title + aspects must be shown before the owner confirms. A listing-derived (browse)
  // candidate that the catalog does not resolve stays visible but cannot be confirmed.
  await Promise.all(ranked.filter((x) => x.source === "browse").map(async (x) => {
    const p = await resolveProduct(ctx, x.epid);
    if (p) { x.title = p.title; x.aspects = p.aspects; }
    else x.unresolved = "The eBay catalog did not return this product, so its title and aspects cannot be checked. It cannot be used until it resolves.";
  }));
  if (!ranked.length) notes.push(noEpid ? `Found ${noEpid} listing(s), but none carries a catalog ID. Set the ePID by hand if you know it.` : "No listings matched. Check the card's player, set and number.");
  return { candidates: ranked, queries, notes, warnings: conn.warnings };
}
