// Feature B (lots): pure logic. A lot is several cards sold as ONE eBay listing. Everything here is
// side-effect free so it can be tested without eBay or Supabase; lib/lotDraft.ts does the I/O.

import { conditionFor, isGraded } from "./ebayDraft.ts";
import type { CardDraft } from "./importer.ts";

export const LOT_CATEGORY_ID = "261329"; // Sports Trading Card Lots (singles are 261328)
export const TITLE_MAX = 80;
export const MIN_LOT_CARDS = 2;

export type LotStatus = "draft" | "listed" | "sold";
export type LotCard = CardDraft & { id: string; lot_id?: string | null };

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
const trimmed = (v: string | null | undefined) => (v ?? "").trim();

/** A lot's live while eBay may sell it: members cannot be listed on their own then. */
export const isLotActive = (status: LotStatus | null | undefined) => status === "draft" || status === "listed";

/** Why this card cannot join a new lot, or null when it can. */
export function lotBlock(c: Pick<LotCard, "status" | "lot_id">): string | null {
  if (c.lot_id) return "it is already in a lot";
  if (c.status !== "in_stock") return `its status is "${c.status}", only in-stock cards can go in a lot`;
  return null;
}

/** Why this card cannot get its own eBay draft, or null when it can. Mirrors the database trigger. */
export const individualListingBlock = (c: { lot_id?: string | null }): string | null =>
  c.lot_id ? "This card is part of a lot. Take it out of the lot (cancel the draft lot) before listing it on its own." : null;

// --- title -----------------------------------------------------------------------------------------

/** "2026 Topps Chrome" when every card shares it, else "". */
export function commonSetLabel(cards: Pick<CardDraft, "year" | "brand" | "set_name">[]): string {
  const labels = new Set(cards.map((c) => [c.year, trimmed(c.brand), trimmed(c.set_name)].filter(Boolean).join(" ")));
  return labels.size === 1 ? [...labels][0] : "";
}

const uniquePlayers = (cards: Pick<CardDraft, "player_names">[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of cards) {
    const p = trimmed(c.player_names);
    if (p && !seen.has(p.toLowerCase())) { seen.add(p.toLowerCase()); out.push(p); }
  }
  return out;
};

/**
 * "Lot of N: <player1>, <player2> +k more - <set>", never longer than 80 characters. Players are dropped
 * from the end (and counted in "+k more") rather than cutting a name in half; the set goes first if even
 * one player cannot fit beside it.
 */
export function lotTitle(cards: Pick<CardDraft, "player_names" | "year" | "brand" | "set_name">[]): string {
  const n = cards.length;
  const head = `Lot of ${n}`;
  const players = uniquePlayers(cards);
  const set = commonSetLabel(cards);
  for (const withSet of set ? [true, false] : [false]) {
    const tail = withSet ? ` - ${set}` : "";
    for (let shown = players.length; shown >= 1; shown--) {
      const more = players.length - shown;
      const list = players.slice(0, shown).join(", ") + (more > 0 ? ` +${more} more` : "");
      const t = `${head}: ${list}${tail}`;
      if (t.length <= TITLE_MAX) return t;
    }
  }
  const fallback = `${head} NFL cards${set ? ` - ${set}` : ""}`;
  return (fallback.length <= TITLE_MAX ? fallback : `${head} NFL football cards`).slice(0, TITLE_MAX);
}

// --- description ------------------------------------------------------------------------------------

export function lotCardLine(c: CardDraft): string {
  const bits = [
    c.year, c.brand, c.set_name, c.subset, `#${c.card_number}`, c.player_names,
    c.parallel && c.parallel !== "Base" ? c.parallel : null, c.serial_to ? `/${c.serial_to}` : null,
    c.is_rookie ? "RC" : null, c.is_auto ? "Auto" : null, c.is_patch ? "Patch" : null,
    isGraded(c) ? `${trimmed(c.grader).toUpperCase()} ${trimmed(c.grade)}` : null,
  ].filter((b) => b !== null && b !== undefined && String(b).trim() !== "");
  return bits.join(" ");
}

/** HTML description: one list item per card with its number and parallel. */
export function lotDescription(cards: CardDraft[]): string {
  const items = cards.map((c) => `<li>${escapeHtml(lotCardLine(c))}</li>`).join("");
  return `<p>${escapeHtml(lotTitle(cards))}</p><p>This lot contains ${cards.length} cards:</p><ul>${items}</ul>`;
}

// --- condition ---------------------------------------------------------------------------------------

/**
 * True only when every member is graded by the same grader AND with the same grade. eBay's graded
 * condition (2750) needs both the grader and the grade descriptor, and one grade cannot describe a lot
 * of different grades, so a same-grader lot with differing grades is not a graded lot.
 */
export function isUniformGradedLot(cards: Pick<CardDraft, "grader" | "grade">[]): boolean {
  if (!cards.every(isGraded)) return false;
  const key = (c: Pick<CardDraft, "grader" | "grade">) => `${trimmed(c.grader).toUpperCase()}|${Number(trimmed(c.grade))}`;
  return new Set(cards.map(key)).size === 1;
}

/**
 * The lot's eBay condition. A mixed lot is ungraded (the description lists each card's grade); only a
 * uniform graded lot gets 2750 with the full grader + grade descriptors. Every member is still validated,
 * so a half-set or unknown grade is refused even in a lot that ends up ungraded.
 */
export function lotCondition(cards: Pick<CardDraft, "grader" | "grade">[]) {
  const conds = cards.map((c) => conditionFor(c));
  return isUniformGradedLot(cards) ? conds[0] : conditionFor({ grader: null, grade: null });
}

// --- aspects, sku, price -------------------------------------------------------------------------------

export function lotAspects(cards: CardDraft[]): Record<string, string[]> {
  const a: Record<string, string[]> = { Sport: ["Football"], League: ["National Football League (NFL)"] };
  const players = uniquePlayers(cards);
  if (players.length) a["Player/Athlete"] = players.slice(0, 20);
  const same = (pick: (c: CardDraft) => string | number | null | undefined) => {
    const vals = new Set(cards.map((c) => trimmed(pick(c) === null || pick(c) === undefined ? "" : String(pick(c)))));
    return vals.size === 1 && [...vals][0] !== "" ? [...vals][0] : null;
  };
  const put = (k: string, v: string | null) => { if (v) a[k] = [v]; };
  put("Year Manufactured", same((c) => c.year));
  put("Card Manufacturer", same((c) => c.brand));
  put("Set", same((c) => c.set_name));
  a["Lot Size"] = [String(cards.length)];
  if (isUniformGradedLot(cards)) {
    a["Graded"] = ["Yes"];
    a["Professional Grader"] = [trimmed(cards[0].grader).toUpperCase()];
    a["Grade"] = [trimmed(cards[0].grade)];
  } else a["Graded"] = ["No"];
  return a;
}

/** The lot's eBay SKU: "lot-" + the id without dashes (36 chars, under the 50 limit). */
export const lotSku = (lotId: string) => `lot-${lotId.replace(/[^a-zA-Z0-9]/g, "")}`.slice(0, 50);
export const isLotSku = (sku: string) => /^lot-[a-zA-Z0-9]+$/.test(sku);

/** Split a lot's total cents over n cards: even shares, the remainder cents go to the first cards. Sums exactly. */
export function splitPrice(totalCents: number, n: number): number[] {
  if (!Number.isInteger(totalCents) || totalCents < 0) throw new Error("price must be whole cents");
  if (!Number.isInteger(n) || n < 1) throw new Error("a lot needs at least one card");
  const base = Math.floor(totalCents / n);
  const extra = totalCents - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

/** The sold cascade as data: one sale row and a "sold" card update per member. */
export function soldCascade(lotId: string, cardIds: string[], totalCents: number, soldAt: string) {
  const prices = splitPrice(totalCents, cardIds.length);
  return {
    note: lotSaleNote(lotId),
    sales: cardIds.map((card_id, i) => ({ card_id, channel: "ebay" as const, sold_at: soldAt, price_cents: prices[i], notes: lotSaleNote(lotId) })),
    cardUpdate: { status: "sold" as const },
  };
}

export const lotSaleNote = (lotId: string) => `lot:${lotId}`;
