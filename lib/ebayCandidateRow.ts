// S26: one eBay candidate row (photo, title, ePID line, amber note, confirm button, listing link). Kept as a
// plain element-returning function so tests can render it and click its button without a DOM.

import { createElement as h } from "react";
import type { Candidate } from "./ebayCatalog.ts";

export const confirmLabel = (c: Candidate, saving: boolean) => (saving ? "Saving…" : c.unresolved ? "Use this ePID (from listing)" : "Use this ePID");

export function CandidateRow({ c, saving, busy, onConfirm }: { c: Candidate; saving: boolean; busy: boolean; onConfirm: (c: Candidate) => void }) {
  return h("li", { className: "flex gap-2 rounded-md border border-zinc-200 p-2 text-xs" },
    c.image && h("img", { src: c.image, alt: c.title, className: "h-24 w-24 shrink-0 rounded object-contain", loading: "lazy" }),
    h("div", { className: "min-w-0 flex-1" },
      h("p", { className: "break-words font-medium" }, c.title),
      h("p", { className: "text-zinc-500" }, `ePID ${c.epid} · ${c.source === "catalog" ? "catalog product" : "from a listing"} · matches: ${c.hits.join(", ") || "none"}`),
      c.aspects.length > 0 && h("p", { className: "mt-1 break-words text-zinc-600" }, c.aspects.map((a) => `${a.name}: ${a.values.join(", ")}`).join(" · ")),
      c.unresolved && h("p", { className: "mt-1 text-amber-700" }, c.unresolved),
      h("div", { className: "mt-1 flex flex-wrap items-center gap-3" },
        h("button", { className: "btn-primary", disabled: busy, onClick: () => onConfirm(c) }, confirmLabel(c, saving)),
        c.url && h("a", { className: "tap text-brand-700 underline", href: c.url, target: "_blank", rel: "noreferrer" }, "View ↗"))));
}
