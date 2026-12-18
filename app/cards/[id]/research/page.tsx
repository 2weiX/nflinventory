"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { money, variantLabel } from "@/lib/format";
import type { Card } from "@/lib/types";
import type { Comp } from "@/lib/values";
import ValueHistory from "@/components/ValueHistory";

type CompsResult = { status: "cached" | "fetched" | "unavailable"; comps: Comp[]; fetched_at: string | null; query: string | null; error?: string };

export default function ResearchPage() {
  const { id } = useParams<{ id: string }>();
  const [card, setCard] = useState<Card | null>(null);
  const [comps, setComps] = useState<CompsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const loadComps = useCallback(async (refresh: boolean) => {
    setLoading(true);
    const { data } = await supabase.auth.getSession();
    const res = await fetch(`/api/cards/${id}/comps${refresh ? "?refresh=1" : ""}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` },
    });
    const body = await res.json();
    setLoading(false);
    if (!res.ok) return setMsg(body.error ?? "Couldn't load comps.");
    setComps(body);
  }, [id]);

  useEffect(() => {
    supabase.from("cards").select("*").eq("id", id).single().then(({ data, error }) => {
      if (error) return setMsg(error.message);
      setCard(data as Card);
    });
    loadComps(false);
  }, [id, loadComps]);

  // Pull a fetched ask into the inventory as the card's ESTIMATE and its value history. Asks are not sales, so
  // there is deliberately no way to write one into comp_cents (the sold price). One atomic RPC (migration 0015)
  // writes the card and the history row together; RLS scopes it.
  const applyAsk = async (comp: Comp) => {
    setMsg(null);
    const wr = await supabase.rpc("set_card_price", { p_card_id: id, p_comp_cents: null, p_estimate_cents: comp.price_cents, p_source: "comps" });
    if (wr.error) return setMsg(wr.error.message);
    setCard({ ...card, estimate_cents: comp.price_cents } as Card);
    setMsg(`Applied ${money(comp.price_cents)} as estimate.`);
  };

  if (!card) return <p role="status" className="animate-pulse text-sm text-zinc-500">{msg ?? "Loading…"}</p>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Link href={`/cards/${id}`} className="tap text-sm text-zinc-500 hover:text-zinc-900">← Card</Link>
        <h1 className="text-lg font-semibold">Price research · {card.player_names} #{card.card_number}</h1>
      </div>
      <p className="text-sm text-zinc-500">
        {[card.year, card.brand, card.set_name, card.subset].filter(Boolean).join(" ")} · {variantLabel(card)} · current value{" "}
        <b className="text-zinc-900">{money(card.estimate_cents)}</b>
      </p>
      {msg && <p className="text-sm text-red-600">{msg}</p>}

      <div className="grid gap-5 lg:grid-cols-2">
        <ValueHistory cardId={id} onRecorded={(c) => setCard({ ...card, estimate_cents: c })} />

        <div className="card space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">eBay comps · last 3 asking prices</h2>
            <button className="btn" disabled={loading} onClick={() => loadComps(true)}>{loading ? "Loading…" : "Refresh"}</button>
          </div>
          <p className="text-xs text-zinc-500">Asking prices, not sales. Separate from the value above (football MCP is the primary price).</p>
          {comps === null ? (
            <p className="text-sm text-zinc-500">Loading…</p>
          ) : comps.comps.length === 0 ? (
            <p className="text-sm text-zinc-500">
              {comps.status === "unavailable"
                ? "No comps cached, and the eBay search is not reachable from here right now."
                : "No active listings found."}
            </p>
          ) : (
            <ul className="divide-y divide-zinc-100 text-sm">
              {comps.comps.map((c, i) => (
                <li key={i} className="flex items-baseline justify-between gap-3 py-1.5">
                  {c.url ? (
                    <a className="tap flex-1 truncate text-sky-700 hover:underline" href={c.url} target="_blank" rel="noreferrer">{c.title || "Listing"} ↗</a>
                  ) : (
                    <span className="flex-1 truncate">{c.title || "Listing"}</span>
                  )}
                  <span className="flex items-center gap-2">
                    <button className="tap px-1 text-xs text-sky-700 underline" onClick={() => applyAsk(c)}>→ est.</button>
                    <b className="tabular-nums">{money(c.price_cents)}</b>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {comps && (
            <p className="text-xs text-zinc-500">
              {comps.fetched_at ? `Fetched ${comps.fetched_at.slice(0, 16).replace("T", " ")} UTC` : "Never fetched"}
              {comps.query ? ` · “${comps.query}”` : ""}
              {comps.status === "unavailable" && comps.error ? ` · ${comps.error}` : ""}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
