"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { money, moneyField, MONEY_HINT } from "@/lib/format";
import { checkManualValue, sortHistory, sourceLabel, type CardValue } from "@/lib/values";

/** Value history for one card (date, value, source) plus a form to record a manual value. */
export default function ValueHistory({ cardId, onRecorded }: { cardId: string; onRecorded?: (cents: number) => void }) {
  const [rows, setRows] = useState<CardValue[] | null>(null);
  const [price, setPrice] = useState("");
  const [source, setSource] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("card_values").select("*").eq("card_id", cardId);
    if (error) return setErr(error.message);
    setRows(sortHistory((data as CardValue[]) ?? []));
  }, [cardId]);

  useEffect(() => { load(); }, [load]);

  async function record() {
    const { cents, bad } = moneyField(price);
    const v = checkManualValue(cents, source);
    if (bad) return setErr(MONEY_HINT);
    if (!v.ok || cents === null) return setErr(v.ok ? "Enter a price." : v.error);
    const ins = await supabase.from("card_values").insert({ card_id: cardId, value_cents: cents, source: v.source });
    if (ins.error) return setErr(ins.error.message);
    // The card keeps the latest value in estimate_cents.
    const upd = await supabase.from("cards").update({ estimate_cents: cents }).eq("id", cardId);
    if (upd.error) return setErr(`Value recorded, but the card's estimate was not updated: ${upd.error.message}`);
    setPrice("");
    setSource("");
    setErr(null);
    onRecorded?.(cents);
    load();
  }

  return (
    <div className="card space-y-3 p-4">
      <h2 className="text-sm font-semibold">Value history</h2>
      {rows === null ? (
        <p className="text-sm text-zinc-500">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-zinc-500">No values recorded yet.</p>
      ) : (
        <ul className="divide-y divide-zinc-100 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex items-baseline justify-between gap-3 py-1.5">
              <span className="text-zinc-500">{r.observed_at.slice(0, 10)}</span>
              <span className="flex-1 truncate text-xs text-zinc-500" title={r.source}>{sourceLabel(r.source)}</span>
              <b className="tabular-nums">{money(r.value_cents)}</b>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <input className="input" placeholder="Value $" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
        <input className="input" placeholder="Source (default: manual)" value={source} onChange={(e) => setSource(e.target.value)} />
      </div>
      {err && <p className="text-xs text-red-600">{err}</p>}
      <button className="btn w-full justify-center" onClick={record}>Record value</button>
    </div>
  );
}

