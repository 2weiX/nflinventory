// S22: the "Your drafts" section of the eBay page. Presentational only (the page fetches /api/ebay/drafts).
// A .ts file with createElement on purpose: node --test cannot load .tsx, and the tests render this directly.

import { createElement as h, type ReactNode } from "react";
import { money } from "@/lib/format";

export type DraftRow = {
  id: string; external_id: string | null; title: string | null; price_cents: number | null; created_at: string; card_id: string;
  card: { player_names: string | null; card_number: string | null; parallel: string | null; set_name: string | null; year: number | null } | null;
};

export const SELL_URL = "https://www.ebay.com/sl/sell";
export const offerUrl = (offerId: string) => `https://www.ebay.com/sh/ovf/${encodeURIComponent(offerId)}`;

const ext = { target: "_blank", rel: "noreferrer" };

function DraftItem({ d }: { d: DraftRow }): ReactNode {
  const c = d.card;
  const what = c
    ? [c.player_names, [c.year, c.set_name].filter(Boolean).join(" "), c.card_number ? `#${c.card_number}` : null, c.parallel].filter(Boolean).join(" · ")
    : d.title ?? "Unknown card";
  return h("li", { className: "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm", "data-draft": d.id },
    h("div", { className: "min-w-0 flex-1 break-words" },
      h("p", { className: "font-medium" }, what),
      h("p", { className: "text-xs text-zinc-500" }, `${new Date(d.created_at).toLocaleDateString()} · offer ${d.external_id ?? "—"}`)),
    h("span", { className: "tabular-nums" }, money(d.price_cents)),
    h("a", { className: "tap underline", href: d.external_id ? offerUrl(d.external_id) : SELL_URL, ...ext }, "Open on eBay ↗"));
}

export function EbayDrafts({ drafts, error }: { drafts: DraftRow[] | null; error?: string | null }): ReactNode {
  return h("section", { className: "card p-4 space-y-2" },
    h("h2", { className: "text-base font-semibold" }, "Your drafts"),
    error ? h("p", { className: "text-sm text-red-700" }, error)
      : drafts === null ? h("p", { className: "text-sm text-zinc-500" }, "Loading drafts…")
      : drafts.length === 0 ? h("div", { className: "empty border-0 bg-transparent py-6" }, h("span", { "aria-hidden": true, className: "empty-icon" }, "🏷️"), h("p", { className: "empty-text" }, "No eBay drafts."), h("a", { className: "btn-primary mt-1", href: "/" }, "Pick a card to draft"))
      : h("ul", { className: "divide-y divide-zinc-100" }, drafts.map((d) => h(DraftItem, { key: d.id, d }))));
}
