import { money, variantLabel } from "./format.ts";
import { priceColumnBadge, scpSearchUrl, sourceBadge, type PriceBadge } from "./priceBadge.ts";
import { STATUS_LABEL, STATUS_STYLE, type Card } from "./types.ts";

/** One inventory row, shaped once. The table (sm and up) and the card list (phones) both render this,
 * so the two layouts can never show different data. */
export type RowView = {
  id: string;
  ids: string[];
  href: string;
  cardNumber: string;
  setLine: string;
  player: string;
  team: string | null;
  variant: string;
  gradeCandidate: "yes" | "maybe" | null;
  qty: number | null;
  statusLabel: string;
  statusStyle: string;
  inLot: boolean;
  price: string;
  /** the PRICE column shows the owner's list price because there is no comp yet */
  priceIsList: boolean;
  estimate: string;
  /** c / e / l source of the EST. PRICE (null when unknown or the column is not applied yet) */
  estimateBadge: PriceBadge | null;
  /** c (real comp) or l (list-price fallback) for the PRICE column */
  priceBadge: PriceBadge | null;
  scpUrl: string;
  ebayCatalog: boolean;
  ebayTitle: string;
  photoUrl: string | null;
  ebayUrl: string | null;
  ebayPrice: string | null;
};

export function rowView(g: Card[], listing?: { external_id: string | null; price_cents: number | null } | null): RowView {
  const c = g[0];
  const priceIsList = c.comp_cents == null && c.list_price_cents != null;
  return {
    id: c.id,
    ids: g.map((x) => x.id),
    href: `/cards/${c.id}`,
    cardNumber: c.card_number,
    setLine: [c.year, c.set_name].filter(Boolean).join(" "),
    player: c.player_names,
    team: c.team ?? null,
    variant: variantLabel(c),
    gradeCandidate: c.grading_candidate === "yes" || c.grading_candidate === "maybe" ? c.grading_candidate : null,
    qty: g.length > 1 ? g.length : null,
    statusLabel: STATUS_LABEL[c.status],
    statusStyle: STATUS_STYLE[c.status],
    inLot: !!c.lot_id,
    price: money(priceIsList ? c.list_price_cents : c.comp_cents),
    priceIsList,
    estimate: money(c.estimate_cents),
    estimateBadge: c.estimate_cents != null ? sourceBadge(c.estimate_source) : null,
    priceBadge: priceColumnBadge(c),
    scpUrl: scpSearchUrl(c),
    ebayCatalog: !!c.ebay_epid,
    ebayTitle: c.ebay_catalog_title ?? "",
    photoUrl: (c as Card & { photo_url?: string | null }).photo_url ?? null,
    // the card's own eBay listing: a direct link plus its euro price (a bid-less auction's current price IS its start price)
    ebayUrl: listing?.external_id ? `https://www.ebay.de/itm/${listing.external_id}` : null,
    ebayPrice: listing?.price_cents != null ? money(listing.price_cents) : null,
  };
}

/** The tick-box state of a (possibly grouped) row against the current selection. */
export const rowSelected = (v: Pick<RowView, "ids">, selected: ReadonlySet<string>) =>
  v.ids.length > 0 && v.ids.every((i) => selected.has(i));

/** Which inventory layout shows at a viewport width: cards below Tailwind's `sm` (640 px), the table from there up.
 * The page switches with CSS (`sm:hidden` / `hidden sm:block`), so there is no JS flash; this pins the contract. */
export const SM_BREAKPOINT_PX = 640;
export const inventoryLayout = (viewportPx: number): "cards" | "table" => (viewportPx < SM_BREAKPOINT_PX ? "cards" : "table");
