// Photo scan (S15) review helpers: turn an editable candidate into S17 entry rows and resolve it against
// the checklist cache. Pure; the page does the Supabase read. UX shape (the matcher proposes, nothing saves
// until you say yes) borrowed from neonbinder/neonbinder-app (MIT, github.com/neonbinder/neonbinder-app),
// credited per the license note in docs/STORIES.md.

import { cardKey, resolveRow, setKey, type CacheRow, type EntryRow, type Resolution } from "./entry.ts";

export type ReviewForm = {
  year: string;
  brand: string;
  set_name: string;
  subset: string;
  player_names: string;
  card_number: string;
  parallel: string;
  is_rookie: boolean;
  is_auto: boolean;
  is_patch: boolean;
};

/** Set-name spellings to try against checklist_cache: "2026 Topps Chrome", "Topps Chrome", "Chrome". */
export function setVariants(f: Pick<ReviewForm, "year" | "brand" | "set_name">): string[] {
  const parts = [f.year, f.brand, f.set_name].map((s) => s.trim());
  const out = [parts.join(" "), `${parts[1]} ${parts[2]}`, `${parts[0]} ${parts[2]}`, parts[2]].map((s) => s.trim()).filter(Boolean);
  return [...new Set(out)];
}

/** Cache keys and card numbers to fetch for a form. */
export function lookupKeys(f: ReviewForm) {
  const raw = f.card_number.trim().replace(/^#/, "");
  return { setKeys: setVariants(f).map(setKey).filter(Boolean), cardNos: [...new Set([raw, cardKey(f.card_number)].filter(Boolean))] };
}

/** First variant whose set is in the cache decides; no match anywhere stays unverified (never a guess). */
export function resolveForm(f: ReviewForm, cache: CacheRow[]): Resolution {
  let last: Resolution = { kind: "unverified", row: rowFor(f, setVariants(f)[0] ?? ""), reason: "no_set" };
  for (const set of setVariants(f)) {
    const res = resolveRow(rowFor(f, set), cache);
    if (!(res.kind === "unverified" && res.reason === "no_set")) return res;
    last = res;
  }
  return last;
}

const rowFor = (f: ReviewForm, set: string): EntryRow => ({ set, cardNo: f.card_number.trim(), hint: f.parallel.trim() });

/** The card row for an unverified, hand-confirmed scan (columns of the cards table). */
export function unverifiedCard(f: ReviewForm) {
  const year = /^\d{4}$/.test(f.year.trim()) ? Number(f.year) : null;
  const n = (s: string) => s.trim() || null;
  return {
    year,
    brand: n(f.brand),
    set_name: n(f.set_name),
    subset: n(f.subset),
    card_number: f.card_number.trim(),
    player_names: f.player_names.trim(),
    parallel: n(f.parallel),
    is_rookie: f.is_rookie,
    is_auto: f.is_auto,
    is_patch: f.is_patch,
    unverified: true,
  };
}

export const canConfirm = (f: ReviewForm) => !!f.card_number.trim() && !!f.player_names.trim();
