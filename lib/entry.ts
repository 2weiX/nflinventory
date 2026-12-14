// Mass-entry grid logic (S17): paste parsing and resolving rows against a cached checklist.
// Pure functions only.

import Papa from "papaparse";

export type EntryRow = { set: string; cardNo: string; hint: string };

export type CacheRow = {
  id: string;
  set_key: string;
  set_label: string;
  card_no: string;
  player_names: string;
  team: string | null;
  subset: string | null;
  parallel: string | null;
  serial_to: number | null;
  is_rookie: boolean;
  is_auto: boolean;
  is_patch: boolean;
  checklist_date: string | null;
  /** Generated from set_label / card_no by migration 0006 (optional: older fixtures and rows lack them). */
  year?: number | null;
  brand?: string | null;
  card_key?: string | null;
};

export type Resolution =
  | { kind: "matched"; row: EntryRow; match: CacheRow }
  | { kind: "review"; row: EntryRow; candidates: CacheRow[]; note?: string }
  | { kind: "unverified"; row: EntryRow; reason: "no_set" | "no_card" | "no_hint_match" };

export const emptyRow = (): EntryRow => ({ set: "", cardNo: "", hint: "" });
export const isBlank = (r: EntryRow) => !r.set.trim() && !r.cardNo.trim() && !r.hint.trim();

export const setKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
// Whitespace exactly as Postgres' \s sees it (migration 0006's generated card_key), not JS's \s: JS also strips no-break
// spaces (U+00A0, U+202F, U+2007, U+1680, U+FEFF) that Postgres keeps, and Postgres strips U+0085 that JS keeps.
// supabase/tests/run-local.mjs diffs the two on every `npm run test:db`; that set comes from PGlite, so spot-check a
// live project with: select count(*) from checklist_cache where card_no ~ '[^\x01-\x7e]';
const PG_SPACE = /[\t\n\v\f\r \u0085\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+/g;
export const cardKey = (s: string) => s.toLowerCase().replace(/^#/, "").replace(PG_SPACE, "").replace(/^0+(?=\d)/, "");
export const BRANDS = ["Upper Deck", "Topps", "Panini", "Donruss", "Bowman", "Leaf", "Score", "Fleer"];

/** Year and brand from a set label ("2026 Topps Chrome"); null where it can't tell. Mirrors migration 0006. */
export function parseSetLabel(label: string): { year: number | null; brand: string | null } {
  const y = /^((?:19|20)\d{2})(?!\d)/.exec(label.trim());
  const brand = BRANDS.find((b) => new RegExp(`(^|[^a-z])${b}([^a-z]|$)`, "i").test(label));
  return { year: y ? Number(y[1]) : null, brand: brand ?? null };
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Splits pasted TSV/CSV text into rows (Set, Card number, Parallel hint). Drops a header line. */
export function parsePaste(text: string): EntryRow[] {
  const { data } = Papa.parse<string[]>(text.replace(/\r\n?/g, "\n").replace(/\n+$/, ""), {
    delimitersToGuess: ["\t", ",", ";"],
    skipEmptyLines: true,
  });
  const rows = data.map((c) => ({ set: (c[0] ?? "").trim(), cardNo: (c[1] ?? "").trim(), hint: (c[2] ?? "").trim() }));
  if (rows.length > 0 && /^set\b/i.test(rows[0].set) && /^(card|#|no)/i.test(rows[0].cardNo)) rows.shift();
  return rows.filter((r) => !isBlank(r));
}

/** Matches one row against cache rows (any sets; the function filters by set and card number). */
export function resolveRow(row: EntryRow, cache: CacheRow[]): Resolution {
  const sk = setKey(row.set);
  const inSet = cache.filter((c) => c.set_key === sk);
  if (!sk || inSet.length === 0) return { kind: "unverified", row, reason: "no_set" };

  const ck = cardKey(row.cardNo);
  const candidates = inSet.filter((c) => cardKey(c.card_no) === ck);
  if (candidates.length === 0) return { kind: "unverified", row, reason: "no_card" };

  const pick = (list: CacheRow[]): Resolution | null =>
    list.length === 1 ? { kind: "matched", row, match: list[0] } : list.length > 1 ? { kind: "review", row, candidates: list } : null;

  const hint = row.hint.trim();
  if (!hint) {
    // No hint means the base card; a single candidate is also unambiguous.
    return pick(candidates.filter((c) => !c.parallel?.trim())) ?? pick(candidates) ?? { kind: "unverified", row, reason: "no_card" };
  }
  const hk = setKey(hint);
  const exact = candidates.filter((c) => setKey(c.parallel ?? "") === hk);
  if (exact.length === 1) return { kind: "matched", row, match: exact[0] };
  const hw = words(hint);
  const loose = candidates.filter((c) => {
    const have = words(`${c.parallel ?? ""} ${c.subset ?? ""}`);
    return hw.every((w) => have.includes(w));
  });
  return pick(exact.length > 1 ? exact : loose) ?? { kind: "unverified", row, reason: "no_hint_match" };
}

export type Summary = { created: number; matched: number; review: number; unverified: number };

export function summarize(res: Resolution[]): Summary {
  const matched = res.filter((r) => r.kind === "matched").length;
  const review = res.filter((r) => r.kind === "review").length;
  const unverified = res.filter((r) => r.kind === "unverified").length;
  return { created: matched + unverified, matched, review, unverified };
}

/** Card insert payload. Unverified rows keep what Dennis typed. */
export type ScanFlags = {
  is_rookie?: boolean; is_auto?: boolean; is_patch?: boolean;
  serial_to?: number | null; serial_number?: number | null;
  color?: string | null; insert_name?: string | null;
  team?: string | null; jersey_number?: string | null;
};

/** `flags` are what the photo scan saw: a checklist row only says "no" by default, so a scan's "yes" is kept. */
export function cardFromResolution(r: Resolution, chosen?: CacheRow, flags: ScanFlags = {}) {
  const m = r.kind === "matched" ? r.match : chosen;
  if (m) {
    const parsed = parseSetLabel(m.set_label);
    return {
      year: m.year ?? parsed.year,
      brand: m.brand ?? parsed.brand,
      set_name: m.set_label,
      subset: m.subset,
      card_number: m.card_no,
      player_names: m.player_names,
      parallel: m.parallel?.trim() || null,
      // the scan read the copy in hand: its serial is the observed truth and wins
      serial_to: flags.serial_to ?? m.serial_to,
      serial_number: flags.serial_number ?? null,
      color: flags.color ?? null,
      insert_name: flags.insert_name ?? null,
      // the scan's reading wins only when the checklist row carries none
      team: m.team ?? flags.team ?? null,
      jersey_number: flags.jersey_number ?? null,
      is_rookie: m.is_rookie || flags.is_rookie === true,
      is_auto: m.is_auto || flags.is_auto === true,
      is_patch: m.is_patch || flags.is_patch === true,
      unverified: false,
    };
  }
  return {
    set_name: r.row.set || null,
    card_number: r.row.cardNo,
    player_names: "Unknown (unverified)",
    parallel: r.row.hint || null,
    unverified: true,
  };
}
