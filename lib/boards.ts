// S16 board prices: the payload contract (docs/INGEST.md, version 1) and the small maths the screens need.
// The harness does the pricing; this file only validates what it sends and derives edge, flags and warnings from it.
// Money is integer cents, the currency is per board, nothing is converted.

export const INGEST_VERSION = 1;
export const MECHANICS = ["auction", "list", "rtb", "rtb-div"] as const;
export const SPOT_KINDS = ["team", "team-player", "team-others", "multi-team", "blank", "division"] as const;
export const CLASSIFICATIONS = ["hand-veto", "category-inherited"] as const;
export const MAX_BOARDS_PER_PUSH = 50;
export const MAX_SPOTS_PER_BOARD = 500;
/** Data older than this is flagged; a board priced while live (volatile) goes stale in minutes. */
export const STALE_MS = 2 * 60 * 60 * 1000;
export const STALE_VOLATILE_MS = 15 * 60 * 1000;
/** With no max bid from the harness the fallback is the room price minus this margin (edge case 5). */
export const FALLBACK_MARGIN_CENTS = 200;

export type Mechanic = (typeof MECHANICS)[number];
export type SpotKind = (typeof SPOT_KINDS)[number];

export type SpotIn = {
  name: string; kind: SpotKind; product: string | null;
  ask_cents: number | null; sold_cents: number | null; room_cents: number | null; room_n: number | null;
  card_cents: number | null; card_coverage: number | null; max_bid_cents: number | null;
};
export type BoardIn = {
  break_id: string; url: string | null; seller: string; title: string | null; product: string; box_kind: string | null; boxes: number;
  mechanic: Mechanic; currency: string; starts_at: string | null; sold_out: boolean; box_cost_cents: number | null; model: string | null;
  priced_at: string; status: string | null; volatile: boolean; classification: (typeof CLASSIFICATIONS)[number] | null; discount: number;
  spots: SpotIn[];
};

export type Validation = { ok: true; boards: BoardIn[] } | { ok: false; status: 400; errors: string[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isoOk = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
const INT_MAX = 2_000_000_000;

/** Checks one whole payload. Any problem rejects ALL of it, so a board is never written partially. */
export function validateIngest(payload: unknown): Validation {
  const errors: string[] = [];
  if (!isObj(payload)) return { ok: false, status: 400, errors: ["body must be a JSON object"] };
  if (payload.version !== INGEST_VERSION) return { ok: false, status: 400, errors: [`unsupported version ${JSON.stringify(payload.version)}: this endpoint speaks version ${INGEST_VERSION}`] };
  if (!Array.isArray(payload.boards) || !payload.boards.length) return { ok: false, status: 400, errors: ["boards must be a non-empty array"] };
  if (payload.boards.length > MAX_BOARDS_PER_PUSH) return { ok: false, status: 400, errors: [`at most ${MAX_BOARDS_PER_PUSH} boards per push`] };

  const boards: BoardIn[] = [];
  const seen = new Set<string>();
  payload.boards.forEach((raw, i) => {
    const at = `boards[${i}]`;
    if (!isObj(raw)) return void errors.push(`${at}: must be an object`);
    const w = typeof raw.break_id === "string" && raw.break_id ? `${at} (break ${raw.break_id.slice(0, 64)})` : at;
    const bad = (m: string) => errors.push(`${w}: ${m}`);
    const str = (k: string, req: boolean, max = 300): string | null => {
      const v = raw[k];
      if (v === undefined || v === null) { if (req) bad(`${k} is required`); return null; }
      if (typeof v !== "string" || (req && !v.trim()) || v.length > max) { bad(`${k} must be a${req ? " non-empty" : ""} string of at most ${max} characters`); return null; }
      return v;
    };
    const cents = (obj: Record<string, unknown>, k: string, label: string): number | null => {
      const v = obj[k];
      if (v === undefined || v === null) return null;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > INT_MAX) { errors.push(`${label}: ${k} must be a whole number of cents, 0 or more`); return null; }
      return v;
    };
    const break_id = str("break_id", true, 64);
    if (break_id !== null) {
      if (!/^[A-Za-z0-9_-]+$/.test(break_id)) bad("break_id may only contain letters, digits, - and _");
      if (seen.has(break_id)) bad("break_id appears twice in this push");
      seen.add(break_id);
    }
    const url = str("url", false, 2000);
    if (url !== null && !/^https?:\/\//i.test(url)) bad("url must be an http(s) link");
    const seller = str("seller", true);
    const title = str("title", false, 500);
    const product = str("product", true);
    const box_kind = str("box_kind", false, 60);
    const model = str("model", false, 200);
    const status = str("status", false, 32);
    const boxes = raw.boxes;
    if (typeof boxes !== "number" || !Number.isInteger(boxes) || boxes < 1 || boxes > 10_000) bad("boxes must be a whole number, 1 or more");
    if (!(MECHANICS as readonly unknown[]).includes(raw.mechanic)) bad(`mechanic must be one of ${MECHANICS.join(", ")}`);
    if (typeof raw.currency !== "string" || !/^[A-Z]{3}$/.test(raw.currency)) bad("currency must be a 3-letter ISO code such as EUR");
    if (raw.starts_at !== undefined && raw.starts_at !== null && !isoOk(raw.starts_at)) bad("starts_at must be an ISO 8601 timestamp");
    if (!isoOk(raw.priced_at)) bad("priced_at is required and must be an ISO 8601 timestamp");
    if (raw.sold_out !== undefined && typeof raw.sold_out !== "boolean") bad("sold_out must be true or false");
    if (raw.volatile !== undefined && typeof raw.volatile !== "boolean") bad("volatile must be true or false");
    if (raw.classification != null && !(CLASSIFICATIONS as readonly unknown[]).includes(raw.classification)) bad(`classification must be one of ${CLASSIFICATIONS.join(", ")}`);
    if (raw.discount != null && (typeof raw.discount !== "number" || !(raw.discount >= 0 && raw.discount < 1))) bad("discount must be a fraction from 0 up to (not including) 1, e.g. 0.2");
    const box_cost_cents = cents(raw, "box_cost_cents", w);

    const spots: SpotIn[] = [];
    if (!Array.isArray(raw.spots) || !raw.spots.length) bad("spots must be a non-empty array (a board scraped before its spots were listed is rejected, its request stays waiting)");
    else if (raw.spots.length > MAX_SPOTS_PER_BOARD) bad(`at most ${MAX_SPOTS_PER_BOARD} spots per board`);
    else raw.spots.forEach((sp, j) => {
      const sw = `${w}: spots[${j}]`;
      if (!isObj(sp)) return void errors.push(`${sw} must be an object`);
      if (typeof sp.name !== "string" || sp.name.length > 200) errors.push(`${sw}: name must be a string`);
      if (!(SPOT_KINDS as readonly unknown[]).includes(sp.kind)) errors.push(`${sw}: kind must be one of ${SPOT_KINDS.join(", ")}`);
      if (sp.product != null && (typeof sp.product !== "string" || sp.product.length > 300)) errors.push(`${sw}: product must be a string`);
      if (sp.card_coverage != null && (typeof sp.card_coverage !== "number" || !(sp.card_coverage >= 0 && sp.card_coverage <= 1))) errors.push(`${sw}: card_coverage must be 0 to 1`);
      spots.push({
        name: String(sp.name ?? ""), kind: sp.kind as SpotKind, product: typeof sp.product === "string" ? sp.product : null,
        ask_cents: cents(sp, "ask_cents", sw), sold_cents: cents(sp, "sold_cents", sw), room_cents: cents(sp, "room_cents", sw), room_n: cents(sp, "room_n", sw),
        card_cents: cents(sp, "card_cents", sw), card_coverage: typeof sp.card_coverage === "number" ? sp.card_coverage : null,
        max_bid_cents: cents(sp, "max_bid_cents", sw),
      });
    });

    boards.push({
      break_id: break_id ?? "", url, seller: seller ?? "", title, product: product ?? "", box_kind, boxes: boxes as number,
      mechanic: raw.mechanic as Mechanic, currency: raw.currency as string, starts_at: (raw.starts_at as string | null | undefined) ?? null,
      sold_out: raw.sold_out === true, box_cost_cents, model, priced_at: raw.priced_at as string, status: status ? status.toLowerCase() : null,
      volatile: raw.volatile === true, classification: (raw.classification as BoardIn["classification"]) ?? null,
      discount: typeof raw.discount === "number" ? raw.discount : 0, spots,
    });
  });
  return errors.length ? { ok: false, status: 400, errors: errors.slice(0, 50) } : { ok: true, boards };
}

// ---------------------------------------------------------------------------------------------------
// The maths behind the screens
// ---------------------------------------------------------------------------------------------------

type Money = number | null | undefined;
export type SpotView = { ask_cents: Money; sold_cents: Money; room_cents: Money; card_cents: Money; max_bid_cents: Money };

/** The ask after the seller's standing discount (rounded half up), or null when there is no ask. */
export const effectiveAsk = (ask: Money, discount: number): number | null =>
  ask === null || ask === undefined ? null : Math.round(ask * (1 - discount) + 1e-9);

/** True when the board carries a standing discount (.20 etc.), so the screen shows the effective ask. */
export const hasDiscount = (discount: Money): boolean => typeof discount === "number" && discount > 0;

/** The max bid to show: the harness's own, else room price minus a margin (never below 0), else null. */
export function maxBid(s: SpotView): number | null {
  if (s.max_bid_cents !== null && s.max_bid_cents !== undefined) return s.max_bid_cents;
  if (s.room_cents !== null && s.room_cents !== undefined) return Math.max(0, s.room_cents - FALLBACK_MARGIN_CENTS);
  return null;
}

/** "Unpriced": no card value for the spot, so no buy is ever flagged on it (edge case 5). */
export const isUnpriced = (s: SpotView): boolean => s.card_cents === null || s.card_cents === undefined;

/** Edge = max bid minus the price to pay (the sold price once sold, else the effective ask). Null when either side is unknown. */
export function edge(s: SpotView, discount = 0): number | null {
  const bid = maxBid(s);
  const pay = s.sold_cents ?? effectiveAsk(s.ask_cents, discount);
  return bid === null || pay === null || pay === undefined ? null : bid - pay;
}

export const isCancelled = (status: string | null | undefined) => status === "cancelled" || status === "canceled" || status === "refunded";

export type BuySettlement = { spentCents: number; owedCents: number; refundedCents: number };

/**
 * What bought spots mean for profit. On a live or completed board every buy is spend. On a cancelled board a buy never ran:
 * until the refund is confirmed it is excluded from profit and shown as money owed back; once confirmed it enters the books
 * as refunded (net cost zero).
 */
export function settleBuys(buys: { price_cents: number; refund_confirmed: boolean }[], boardStatus: string | null): BuySettlement {
  const out: BuySettlement = { spentCents: 0, owedCents: 0, refundedCents: 0 };
  const cancelled = isCancelled(boardStatus);
  for (const b of buys) {
    if (!cancelled) out.spentCents += b.price_cents;
    else if (b.refund_confirmed) out.refundedCents += b.price_cents;
    else out.owedCents += b.price_cents;
  }
  return out;
}

/** A good buy: priced, still open (not sold), board not cancelled, and the max bid beats the effective ask. */
export function isBuyFlag(s: SpotView, discount = 0, boardStatus: string | null = null): boolean {
  if (isUnpriced(s) || (s.sold_cents !== null && s.sold_cents !== undefined) || isCancelled(boardStatus)) return false;
  const e = edge(s, discount);
  return e !== null && e > 0;
}

/** Whole-board ratio: total asks / (boxes x box cost). Null when the box cost or box count is unknown. */
export function wholeBoardRatio(spots: { ask_cents: Money; sold_cents?: Money }[], boxes: number, boxCostCents: Money): number | null {
  if (!boxCostCents || !boxes || boxes < 1) return null;
  const total = spots.reduce((sum, s) => sum + (s.ask_cents ?? s.sold_cents ?? 0), 0);
  return total / (boxes * boxCostCents);
}

/** Spots sorted by edge, best first; spots with no edge sink to the bottom. Ties keep the board order. */
export function sortByEdge<T extends SpotView & { idx: number }>(spots: T[], discount = 0): T[] {
  return [...spots].sort((a, b) => {
    const ka = edge(a, discount), kb = edge(b, discount);
    if (ka === null && kb === null) return a.idx - b.idx;
    if (ka === null) return 1;
    if (kb === null) return -1;
    return kb - ka || a.idx - b.idx;
  });
}

const TERMINAL = new Set(["completed", "cancelled", "canceled", "refunded", "ended", "sold_out"]);

/** Boards list scope (owner ruling 16 Dec): upcoming or live boards only, no history. Without a status, a board is
 * current when it has not sold out and started less than 24 h ago (or has no start time yet). */
export function isUpcomingOrLive(b: { status: string | null; sold_out: boolean; starts_at: string | null }, now: number): boolean {
  if (b.status) return !TERMINAL.has(b.status);
  if (b.sold_out) return false;
  return b.starts_at === null || Date.parse(b.starts_at) > now - 24 * 3_600_000;
}

/** Data-age warning: the last push is over 2 hours old (15 minutes for a board priced while live). */
export function staleness(lastIngestedAt: string, volatile: boolean, now: number): { stale: boolean; ageMs: number; limitMs: number } {
  const ageMs = Math.max(0, now - Date.parse(lastIngestedAt));
  const limitMs = volatile ? STALE_VOLATILE_MS : STALE_MS;
  return { stale: ageMs > limitMs, ageMs, limitMs };
}

export function ageLabel(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h ${min % 60} min ago` : `${Math.floor(h / 24)} days ago`;
}

/** Money in the board's own currency, never converted. */
export const moneyIn = (cents: Money, currency: string): string =>
  cents === null || cents === undefined ? "—" : (cents / 100).toLocaleString("de-DE", { style: "currency", currency });

/** The break id of a pasted Whatnot link (or a bare id): the last path segment on whatnot.com. Null when it is neither. */
export function parseBreakId(input: string): { breakId: string; url: string | null } | null {
  const s = input.trim();
  if (/^[A-Za-z0-9_-]{4,64}$/.test(s)) return { breakId: s, url: null };
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !/(^|\.)whatnot\.com$/i.test(u.hostname)) return null;
  const last = u.pathname.split("/").filter(Boolean).pop();
  return last && /^[A-Za-z0-9_-]{4,64}$/.test(last) ? { breakId: last, url: u.href } : null;
}

/** Random-team boards (the team a buyer gets is drawn) are labelled in the UI. */
export const isRandomTeam = (mechanic: string) => mechanic === "rtb" || mechanic === "rtb-div";
export const MECHANIC_LABEL: Record<string, string> = { auction: "Auction", list: "List", rtb: "Random team", "rtb-div": "Random team (division)" };
