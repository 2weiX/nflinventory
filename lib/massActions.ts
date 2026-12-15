// Mass actions in the inventory view: pure logic. Selection state, per-card plans (what each action may do to
// each card, and why it refuses the rest) and the one-line summary. No I/O here; lib/massRun.ts does that.

import type { Status } from "./types.ts";

export type BulkCard = {
  id: string;
  player_names: string;
  card_number: string;
  status: Status;
  lot_id?: string | null;
  notes: string | null;
  updated_at: string;
  list_price_cents: number | null;
  comp_cents: number | null;
  estimate_cents: number | null;
};

/** Facts gathered fresh from the database before an action; the existing lot/draft guards stay authoritative. */
export type Guards = {
  /** lot ids whose lot is live (draft or listed) */
  liveLotIds: ReadonlySet<string>;
  /** card ids with their own live eBay listing row (draft, active or listed) */
  draftCardIds: ReadonlySet<string>;
  /** card ids that already have a sale recorded */
  saleCardIds: ReadonlySet<string>;
};

export type SkipReason = "in_lot" | "live_draft" | "sold" | "already_sold" | "no_price" | "unchanged" | "stale";
export type Outcome =
  | { id: string; label: string; result: "done" }
  | { id: string; label: string; result: "skipped"; reason: SkipReason }
  | { id: string; label: string; result: "failed"; detail: string };

export const cardLabel = (c: Pick<BulkCard, "player_names" | "card_number">) => `${c.player_names} #${c.card_number}`;

export const SKIP_TEXT: Record<SkipReason, (n: number) => string> = {
  in_lot: (n) => (n === 1 ? "in a lot" : "in lots"),
  live_draft: (n) => (n === 1 ? "live draft" : "live drafts"),
  sold: (n) => (n === 1 ? "sold card (financial record)" : "sold cards (financial records)"),
  already_sold: () => "already sold",
  no_price: () => "no price to record a sale",
  unchanged: () => "nothing to change",
  stale: () => "changed meanwhile, reload",
};

/** Longer per-card sentence for the result list. */
export const SKIP_LONG: Record<SkipReason, string> = {
  in_lot: "it is part of a live lot (take it out of the lot first)",
  live_draft: "it has a live eBay draft (use Release draft on its card page)",
  sold: "it is sold: a sold card is a financial record (tick the override to delete it)",
  already_sold: "it is already sold",
  no_price: "it has no list price, comp or estimate to record the sale at",
  unchanged: "it already has that value",
  stale: "it was changed by someone else since this view loaded (nothing was written), reload and retry",
};

// --- selection (per current view) --------------------------------------------------------------------------

/** Tick or untick a group of ids: all ticked -> untick them all, otherwise tick them all. */
export function toggleIds(selected: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  const next = new Set(selected);
  const all = ids.length > 0 && ids.every((i) => next.has(i));
  for (const i of ids) all ? next.delete(i) : next.add(i);
  return next;
}

/** Selection is per current view: ids that left the view (filter changed, card deleted) drop out. */
export function pruneSelection(selected: ReadonlySet<string>, visibleIds: Iterable<string>): Set<string> {
  const visible = new Set(visibleIds);
  return new Set([...selected].filter((i) => visible.has(i)));
}

export const selectAllIds = (visibleIds: readonly string[]): Set<string> => new Set(visibleIds);

/** Selection set -> the cards, in view order, ignoring ids that no longer exist. */
export const selectedCards = <T extends { id: string }>(cards: readonly T[], selected: ReadonlySet<string>): T[] =>
  cards.filter((c) => selected.has(c.id));

// --- guards ----------------------------------------------------------------------------------------------

function guardReason(c: BulkCard, g: Guards): SkipReason | null {
  if (c.lot_id && g.liveLotIds.has(c.lot_id)) return "in_lot";
  if (g.draftCardIds.has(c.id)) return "live_draft";
  return null;
}

const skipped = (c: BulkCard, reason: SkipReason): Outcome => ({ id: c.id, label: cardLabel(c), result: "skipped", reason });

// --- delete ----------------------------------------------------------------------------------------------

export type DeletePlan = { todo: BulkCard[]; skipped: Outcome[]; soldIncluded: number };

/** Sold cards are financial records: excluded unless the owner explicitly overrides. */
export function planDelete(cards: readonly BulkCard[], g: Guards, opts: { includeSold: boolean }): DeletePlan {
  const todo: BulkCard[] = [];
  const out: Outcome[] = [];
  let soldIncluded = 0;
  for (const c of cards) {
    const reason = guardReason(c, g) ?? (c.status === "sold" && !opts.includeSold ? "sold" : null);
    if (reason) out.push(skipped(c, reason));
    else {
      if (c.status === "sold") soldIncluded++;
      todo.push(c);
    }
  }
  return { todo, skipped: out, soldIncluded };
}

// --- mark sold -------------------------------------------------------------------------------------------

/** How a card without a sale record gets one: its own price, one price for all, or none (status only). */
export type SaleMode = { kind: "card_price" } | { kind: "fixed"; cents: number } | { kind: "status_only" };

export type SaleItem = { card: BulkCard; saleCents: number | null };
export type MarkSoldPlan = { todo: SaleItem[]; skipped: Outcome[] };

/** The price a card sells at under card_price: list price, else comp, else estimate. */
export const cardSalePrice = (c: Pick<BulkCard, "list_price_cents" | "comp_cents" | "estimate_cents">): number | null =>
  [c.list_price_cents, c.comp_cents, c.estimate_cents].find((v) => v !== null && v > 0) ?? null;

export function planMarkSold(cards: readonly BulkCard[], g: Guards, mode: SaleMode): MarkSoldPlan {
  const todo: SaleItem[] = [];
  const out: Outcome[] = [];
  for (const c of cards) {
    const reason = guardReason(c, g) ?? (c.status === "sold" ? "already_sold" : null);
    if (reason) { out.push(skipped(c, reason)); continue; }
    if (g.saleCardIds.has(c.id) || mode.kind === "status_only") { todo.push({ card: c, saleCents: null }); continue; }
    const cents = mode.kind === "fixed" ? mode.cents : cardSalePrice(c);
    if (cents === null || cents <= 0) out.push(skipped(c, "no_price"));
    else todo.push({ card: c, saleCents: cents });
  }
  return { todo, skipped: out };
}

// --- edit ------------------------------------------------------------------------------------------------

/** Statuses a bulk edit may set. "sold" goes through Mark sold so the sale record is not forgotten. */
export const BULK_EDIT_STATUSES: Status[] = ["in_stock", "listed", "personal"];

export type EditForm = { status: Status | null; note: { text: string; mode: "replace" | "append" } | null };
export type EditItem = { card: BulkCard; patch: { status?: Status; notes?: string | null } };
export type EditPlan = { todo: EditItem[]; skipped: Outcome[] };

/** Why the form is unusable (nothing to apply, or a field bulk edit refuses), or null. */
export function editFormProblem(f: EditForm): string | null {
  if (!f.status && !(f.note && f.note.text.trim())) return "Choose a status or write a note to apply.";
  if (f.status && !BULK_EDIT_STATUSES.includes(f.status)) return 'Use "Mark sold" to sell cards; bulk edit cannot set "sold".';
  return null;
}

export function applyNote(current: string | null, note: { text: string; mode: "replace" | "append" }): string | null {
  const text = note.text.trim();
  if (!text) return current;
  return note.mode === "append" && current?.trim() ? `${current.trimEnd()}\n${text}` : text;
}

export function planEdit(cards: readonly BulkCard[], g: Guards, f: EditForm): EditPlan {
  const todo: EditItem[] = [];
  const out: Outcome[] = [];
  for (const c of cards) {
    const patch: EditItem["patch"] = {};
    if (f.status) {
      // a status change is refused for lot members and sold cards (their status is the sale's business)
      const reason = guardReason(c, g) ?? (c.status === "sold" ? "sold" : null);
      if (reason) { out.push(skipped(c, reason)); continue; }
      if (f.status !== c.status) patch.status = f.status;
    }
    if (f.note && f.note.text.trim()) {
      const notes = applyNote(c.notes, f.note);
      if (notes !== c.notes) patch.notes = notes;
    }
    if (Object.keys(patch).length === 0) out.push(skipped(c, "unchanged"));
    else todo.push({ card: c, patch });
  }
  return { todo, skipped: out };
}

// --- summary ---------------------------------------------------------------------------------------------

export type SummaryCounts = { done: number; skipped: number; failed: number; byReason: Partial<Record<SkipReason, number>> };

export function countOutcomes(outcomes: readonly Outcome[]): SummaryCounts {
  const counts: SummaryCounts = { done: 0, skipped: 0, failed: 0, byReason: {} };
  for (const o of outcomes) {
    if (o.result === "done") counts.done++;
    else if (o.result === "failed") counts.failed++;
    else {
      counts.skipped++;
      counts.byReason[o.reason] = (counts.byReason[o.reason] ?? 0) + 1;
    }
  }
  return counts;
}

const REASON_ORDER: SkipReason[] = ["in_lot", "live_draft", "sold", "already_sold", "no_price", "unchanged", "stale"];

/** "deleted 9, skipped 3 (2 in lots, 1 live draft)". Partial success is never silent; zero parts are named too. */
export function summarize(verb: string, outcomes: readonly Outcome[]): string {
  const c = countOutcomes(outcomes);
  const parts = [`${verb} ${c.done}`];
  if (c.skipped) {
    const why = REASON_ORDER.filter((r) => c.byReason[r]).map((r) => `${c.byReason[r]} ${SKIP_TEXT[r](c.byReason[r]!)}`);
    parts.push(`skipped ${c.skipped} (${why.join(", ")})`);
  }
  if (c.failed) parts.push(`failed ${c.failed}`);
  return parts.join(", ");
}

/** Per-card lines for the result list (skips and failures first, with the reason). */
export function outcomeLines(outcomes: readonly Outcome[]): string[] {
  const rank = (o: Outcome) => (o.result === "failed" ? 0 : o.result === "skipped" ? 1 : 2);
  return [...outcomes].sort((a, b) => rank(a) - rank(b)).map((o) =>
    o.result === "done" ? `${o.label}: done`
    : o.result === "skipped" ? `${o.label}: skipped, ${SKIP_LONG[o.reason]}`
    : `${o.label}: failed, ${o.detail}`);
}
