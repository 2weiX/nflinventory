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
  serial_to: string;
  serial_number: string;
  color: string;
  insert_name: string;
  team: string;
  jersey_number: string;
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

/** Cache keys to fetch for a form: set keys and the normalised card key (checklist_cache.card_key), so "007" finds "7". */
export function lookupKeys(f: ReviewForm) {
  return { setKeys: setVariants(f).map(setKey).filter(Boolean), cardKeys: [cardKey(f.card_number)].filter(Boolean) };
}

/** First variant whose set is in the cache decides; no match anywhere stays unverified (never a guess). */
export function resolveForm(f: ReviewForm, cache: CacheRow[]): Resolution {
  let last: Resolution = { kind: "unverified", row: rowFor(f, setVariants(f)[0] ?? ""), reason: "no_set" };
  for (const set of setVariants(f)) {
    const res = resolveRow(rowFor(f, set), cache);
    if (!(res.kind === "unverified" && res.reason === "no_set")) return unconfirmedParallel(f, res, cache);
    last = res;
  }
  return last;
}

/**
 * A scan with no readable parallel must not become the base card when the checklist has several versions of
 * that number: the base is a guess, so it goes to review with a note (mass entry keeps "no hint = base").
 */
function unconfirmedParallel(f: ReviewForm, res: Resolution, cache: CacheRow[]): Resolution {
  if (res.kind !== "matched" || f.parallel.trim()) return res;
  const sk = setKey(res.row.set);
  const ck = cardKey(res.row.cardNo);
  const candidates = cache.filter((c) => c.set_key === sk && cardKey(c.card_no) === ck);
  if (candidates.length < 2) return res;
  return { kind: "review", row: res.row, candidates, note: "Parallel unconfirmed: the photo shows no parallel, and this card number has several versions. Pick the right one." };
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
    serial_to: /^\d+$/.test(f.serial_to.trim()) ? Number(f.serial_to) : null,
    serial_number: /^\d+$/.test(f.serial_number.trim()) ? Number(f.serial_number) : null,
    color: n(f.color),
    insert_name: n(f.insert_name),
    team: n(f.team),
    jersey_number: n(f.jersey_number),
    is_rookie: f.is_rookie,
    is_auto: f.is_auto,
    is_patch: f.is_patch,
    unverified: true,
  };
}

export const canConfirm = (f: ReviewForm) => !!f.card_number.trim() && !!f.player_names.trim();
