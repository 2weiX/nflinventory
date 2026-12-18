// S19 pricing panel, pure logic: the cc `pc` reply parser, variant matching, EUR conversion and the write rules.
// Money is integer cents. cc prices are USD; they are converted to EUR at the daily rate at the edge, here.

import { usdToEurCents } from "./fx.ts";
import { parallelsMatch } from "./parallels.ts";

export const SOLD_NONE = "no sold price on file";
export const PSA10_NONE = "no PSA 10 on file";

export type PcPrice = { usd_cents: number; guess: boolean };
export type PcRow = {
  card_no: string;
  parallel: string | null;
  run: number | null;
  raw: PcPrice | null;
  psa10: PcPrice | null;
  g9: PcPrice | null;
  strict: PcPrice | null; // tier-median estimate
  relaxed: PcPrice | null; // ladder-derivation estimate
  as_of?: string | null;
  scp_url?: string | null; // the card's sportscardspro product page
  real?: boolean; // a stored/guessed row is not a sold price
};

export type PanelEstimate = { key: "strict" | "relaxed"; method: "tier-median" | "ladder-derivation"; cents: number };
export const METHOD = { strict: "tier-median", relaxed: "ladder-derivation" } as const;

/** One cc price cell -> USD cents. Numbers are dollars; "12.50*" is a guesstimate (the pc tool's star); `<key>_cents` is cents. */
function cell(o: Record<string, unknown>, keys: string[]): PcPrice | null {
  for (const k of keys) {
    const c = o[`${k}_cents`];
    if (typeof c === "number" && c > 0) return { usd_cents: Math.round(c), guess: false };
    let v = o[k];
    if (v && typeof v === "object") { const n = v as Record<string, unknown>; v = n.price ?? n.usd ?? n.value; }
    let guess = false;
    if (typeof v === "string") {
      guess = v.includes("*");
      v = Number(v.replace(/[^0-9.]/g, ""));
    }
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return { usd_cents: Math.round(v * 100), guess };
  }
  return null;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The rows of a `pc` reply (a bare array, or under rows / items / results / cards), normalised. Junk rows are dropped. */
export function parsePcReply(raw: unknown): PcRow[] {
  if (typeof raw === "string") return parsePcJsonLine(raw);
  const list = Array.isArray(raw) ? raw
    : raw && typeof raw === "object" ? ((raw as Record<string, unknown>).rows ?? (raw as Record<string, unknown>).items ?? (raw as Record<string, unknown>).results ?? (raw as Record<string, unknown>).cards)
    : null;
  if (!Array.isArray(list)) return [];
  const out: PcRow[] = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const no = o.card_no ?? o.card_number ?? o.number;
    const card_no = typeof no === "string" || typeof no === "number" ? String(no).trim() : "";
    if (!card_no) continue;
    const run = Number(String(o.run ?? o.print_run ?? o.serial_to ?? "").replace(/[^0-9]/g, ""));
    out.push({
      card_no,
      parallel: str(o.parallel) ?? str(o.parallel_name),
      run: Number.isInteger(run) && run > 0 ? run : null,
      raw: cell(o, ["raw", "latest_raw", "price_raw"]),
      psa10: cell(o, ["psa10", "psa_10"]),
      g9: cell(o, ["g9"]),
      strict: cell(o, ["est_strict", "estimate_strict", "estimate", "price_estimate"]),
      relaxed: cell(o, ["est_relaxed", "estimate_relaxed", "estimate_alt", "alt_estimate"]),
      ...(o.kind === "real" || o.real === true ? { real: true } : {}),
    });
  }
  return out;
}

const PCJSON = "#PCJSON#";
const usd = (v: unknown): PcPrice | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? { usd_cents: Math.round(v * 100), guess: false } : null);

/** The rows of the pc tool's text reply: the JSON array after its "#PCJSON#" marker. No marker or bad JSON -> no rows. */
function parsePcJsonLine(text: string): PcRow[] {
  const at = text.indexOf(PCJSON);
  if (at < 0) return [];
  let list: unknown;
  try { list = JSON.parse(text.slice(at + PCJSON.length).split("\n")[0].trim()); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const out: PcRow[] = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const card_no = typeof o.card_no === "string" || typeof o.card_no === "number" ? String(o.card_no).trim() : "";
    if (!card_no) continue;
    const run = Number(String(o.run ?? "").replace(/[^0-9]/g, ""));
    out.push({
      card_no,
      parallel: str(o.parallel),
      run: Number.isInteger(run) && run > 0 ? run : null,
      raw: usd(o.raw_usd),
      psa10: usd(o.psa10_usd),
      g9: usd(o.g9_usd),
      strict: usd(o.est_median) ?? usd(o.est_avg),
      relaxed: usd(o.est_avg) ?? usd(o.est_median),
      as_of: str(o.as_of),
      scp_url: str(o.scp_url),
      real: o.kind === "real",
    });
  }
  return out;
}

const stripZeros = (s: string) => s.trim().toLowerCase().replace(/^0+(?=\d)/, "");

/** The one pc row that is this card (card number + parallel, plus the print run when both sides have one); null when none or ambiguous. */
export function pickPcVariant(rows: PcRow[], card: { card_number: string; parallel: string | null; serial_to: number | null }): PcRow | null {
  const hits = rows.filter((r) =>
    stripZeros(r.card_no) === stripZeros(card.card_number) &&
    parallelsMatch(card.parallel, r.parallel) &&
    (!card.serial_to || !r.run || card.serial_to === r.run));
  return hits.length === 1 ? hits[0] : null;
}

export const toEur = (p: PcPrice | null, rate: number): number | null => (p ? usdToEurCents(p.usd_cents, rate) : null);

/** The panel's cc side in EUR: both estimates (display-only, always shown when present) and the PSA 10 (else null, never interpolated). */
export function ccPanel(row: PcRow | null, rate: number) {
  const estimates: PanelEstimate[] = [];
  if (row) for (const key of ["strict", "relaxed"] as const) {
    const cents = toEur(row[key], rate);
    if (cents !== null) estimates.push({ key, method: METHOD[key], cents });
  }
  const psa = row?.psa10 ?? null;
  return {
    variant: row ? { card_no: row.card_no, parallel: row.parallel, run: row.run } : null,
    estimates,
    psa10: psa ? { cents: usdToEurCents(psa.usd_cents, rate), estimated: psa.guess } : null,
  };
}

/** The exact variant's sold-based price in EUR cents: only a real (kind "real", non-guesstimate) raw price counts; else null. */
export const pcExactCents = (row: PcRow | null, rate: number): number | null => (row?.real === true && row.raw && !row.raw.guess ? toEur(row.raw, rate) : null);

export type Tier = "exact" | "set" | "player";
export type WritePlan = { comp_cents?: number; estimate_cents?: number; source: string; note: string };

const eur = (cents: number) => (cents / 100).toFixed(2);
const asks = (n: number) => `${n} asking price${n === 1 ? "" : "s"}`;

/** What the price store's exact variant writes (S27l): the sold-based price is a real comp, and the estimate follows it. */
export function planPcExactWrite(row: PcRow, cents: number): WritePlan | null {
  if (row.real !== true || !row.raw) return null; // a stored or guessed estimate never writes comp_cents
  return {
    comp_cents: cents,
    estimate_cents: cents,
    source: "pc-exact",
    note: `comp set to ${eur(cents)} EUR from the price store's exact variant (sold-based); the estimate follows it`,
  };
}

/** What a tap on the eBay asks writes: estimate_cents only. Live asks are not sold prices, so comp_cents is never written. */
export function planAsksWrite(tier: Tier, cents: number, n: number): WritePlan {
  return {
    estimate_cents: cents,
    source: tier === "exact" ? "comps-exact" : `comps-${tier}`,
    note: tier === "exact"
      ? `estimate set to ${eur(cents)} EUR from ${asks(n)} of the exact card - asks, not a sold comp`
      : `estimate set to ${eur(cents)} EUR from the ${tier === "set" ? "set tier (right card, any parallel/number)" : "player + year tier"} - not a comp for the exact card`,
  };
}

/** What a tap on a cc estimate writes: estimate_cents only, with the method in the history source. */
export function planCcEstimateWrite(e: PanelEstimate, ebayNothing: boolean): WritePlan {
  return {
    estimate_cents: e.cents,
    source: e.key === "strict" ? "cc-estimate" : "cc-estimate-relaxed",
    note: `estimate set to ${eur(e.cents)} EUR from the cc ${e.method} estimate${ebayNothing ? " - eBay returned nothing" : ""}`,
  };
}

export const median = (xs: number[]) => {
  const s = xs.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
