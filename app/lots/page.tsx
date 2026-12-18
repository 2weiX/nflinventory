"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { centsToInput, MONEY_HINT, money, toCents } from "@/lib/format";

type Lot = {
  id: string;
  title: string;
  price_cents: number;
  status: "draft" | "listed" | "sold";
  ebay_offer_id: string | null;
  ebay_item_id: string | null;
  created_at: string;
  sold_at: string | null;
  lot_cards: { cards: { id: string; player_names: string; card_number: string; set_name: string | null; year: number | null; parallel: string | null } | null }[];
};

const STYLE = { draft: "bg-amber-100 text-amber-800", listed: "bg-sky-100 text-sky-800", sold: "bg-zinc-200 text-zinc-700" } as const;
const authHeader = async () => ({ authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token ?? ""}`, "content-type": "application/json" });

export default function LotsPage() {
  const [lots, setLots] = useState<Lot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("lots")
      .select("id, title, price_cents, status, ebay_offer_id, ebay_item_id, created_at, sold_at, lot_cards!lot_cards_lot_id_fkey(cards!lot_cards_card_id_fkey(id, player_names, card_number, set_name, year, parallel))")
      .order("created_at", { ascending: false });
    if (error) return setError(error.message);
    setLots(data as unknown as Lot[]);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function act(lot: Lot, what: "publish" | "sold" | "cancel") {
    let init: RequestInit;
    let url = `/api/lots/${lot.id}`;
    if (what === "publish") {
      if (!window.confirm(`Publish "${lot.title}" on eBay at ${money(lot.price_cents)}? This makes the listing live.`)) return;
      url += "/publish";
      init = { method: "POST" };
    } else if (what === "sold") {
      const answer = window.prompt(`Mark this lot sold. Total sale price in dollars (split evenly over ${lot.lot_cards.length} cards):`, centsToInput(lot.price_cents));
      if (answer === null) return;
      const cents = toCents(answer);
      if (!cents || cents <= 0) return setMsg({ ok: false, text: `${MONEY_HINT} (a positive amount).` });
      url += "/sold";
      init = { method: "POST", body: JSON.stringify({ price_cents: cents }) };
    } else {
      if (!window.confirm("Cancel this draft lot? The eBay draft is deleted and the cards become available again.")) return;
      init = { method: "DELETE" };
    }
    setBusy(lot.id);
    setMsg(null);
    try {
      const res = await fetch(url, { ...init, headers: await authHeader() });
      const j = await res.json().catch(() => ({}));
      setMsg(res.ok ? { ok: true, text: what === "sold" ? `Lot sold: ${j.cards} cards marked sold.${j.note ? ` ${j.note}` : ""}` : what === "publish" ? "Lot published on eBay." : "Lot cancelled." } : { ok: false, text: j.message ?? "That did not work." });
      await load();
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>;
  if (!lots) return <p role="status" className="animate-pulse text-sm text-zinc-500">Loading lots…</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
        <h1>Lots</h1>
        <p className="text-sm text-zinc-500">Select 2 or more cards on the inventory page and click “List as a lot”.</p>
        <Link href="/" className="tap text-sm font-medium text-brand-700 underline">Go to inventory</Link>
      </div>
      {msg && <p className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-600"}`}>{msg.text}</p>}
      {!lots.length && (
        <div className="empty">
          <span aria-hidden className="empty-icon">📦</span>
          <p className="empty-title">No lots yet</p>
          <p className="empty-text">Bundle two or more in-stock cards into one eBay lot draft. Pick the cards on the inventory page.</p>
          <Link href="/" className="btn-primary mt-2">Pick cards in inventory</Link>
        </div>
      )}
      {lots.map((lot) => (
        <div key={lot.id} className="card card-hover space-y-2 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className={`chip ${STYLE[lot.status]}`}>{lot.status}</span>
            <span className="min-w-0 break-words font-medium">{lot.title}</span>
            <span className="ml-auto text-lg font-bold tabular-nums text-brand-900">{money(lot.price_cents)}</span>
          </div>
          <ul className="grid gap-x-6 text-sm text-zinc-600 sm:grid-cols-2">
            {lot.lot_cards.map((lc) => lc.cards && (
              <li key={lc.cards.id}>
                <Link href={`/cards/${lc.cards.id}`} className="tap break-words hover:underline">
                  {[lc.cards.year, lc.cards.set_name, `#${lc.cards.card_number}`, lc.cards.player_names, lc.cards.parallel].filter(Boolean).join(" ")}
                </Link>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2 text-sm">
            {lot.status === "draft" && (
              <>
                <a className="btn" href="https://www.ebay.com/sh/lst/drafts" target="_blank" rel="noreferrer">Open Seller Hub drafts ↗</a>
                <button className="btn" disabled={busy === lot.id || !lot.ebay_offer_id} onClick={() => act(lot, "publish")}>Publish on eBay</button>
                <button className="btn" disabled={busy === lot.id} onClick={() => act(lot, "cancel")}>Cancel draft</button>
              </>
            )}
            {lot.status !== "sold" && <button className="btn" disabled={busy === lot.id} onClick={() => act(lot, "sold")}>Mark sold</button>}
            {lot.status === "sold" && <span className="text-zinc-500">Sold {lot.sold_at?.slice(0, 10)} · all {lot.lot_cards.length} cards marked sold</span>}
          </div>
        </div>
      ))}
    </div>
  );
}
