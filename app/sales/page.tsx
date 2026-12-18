"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { download, money, toCsv } from "@/lib/format";
import type { SyncResult } from "@/lib/salesSync";

type Row = {
  id: string;
  card_id: string;
  channel: string;
  sold_at: string;
  price_cents: number;
  fees_cents: number;
  shipping_cents: number;
  cards: { player_names: string; card_number: string; set_name: string | null; year: number | null; cost_cents: number | null } | null;
};

export default function SalesPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [sync, setSync] = useState<{ busy: boolean; result?: SyncResult; error?: string }>({ busy: false });
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
      const out: Row[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from("sales")
          .select("id, card_id, channel, sold_at, price_cents, fees_cents, shipping_cents, cards!sales_card_id_fkey(player_names, card_number, set_name, year, cost_cents)")
          .order("sold_at", { ascending: false })
          .order("id")
          .range(from, from + 999);
        if (error) return setErr(error.message);
        out.push(...(data as unknown as Row[]));
        if (data.length < 1000) return setRows(out);
      }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const runSync = async (preview: boolean) => {
    setSync({ busy: true });
    try {
      const token = (await supabase.auth.getSession()).data.session?.access_token ?? "";
      const res = await fetch(`/api/ebay/sales-sync${preview ? "?preview=1" : ""}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return setSync({ busy: false, error: (j as { error?: string }).error ?? `Sync failed (${res.status}).` });
      setSync({ busy: false, result: j as SyncResult });
      if (!preview) await load();
    } catch {
      setSync({ busy: false, error: "Could not reach the server." });
    }
  };

  const years = useMemo(() => [...new Set((rows ?? []).map((r) => r.sold_at.slice(0, 4)))].sort().reverse(), [rows]);
  const shown = useMemo(() => (rows ?? []).filter((r) => year === "all" || r.sold_at.startsWith(year)), [rows, year]);

  const sum = useMemo(() => {
    const t = { revenue: 0, fees: 0, shipping: 0, cost: 0, profit: 0, byChannel: {} as Record<string, { n: number; profit: number }> };
    for (const r of shown) {
      const cost = r.cards?.cost_cents ?? 0;
      const p = r.price_cents - r.fees_cents - r.shipping_cents - cost;
      t.revenue += r.price_cents; t.fees += r.fees_cents; t.shipping += r.shipping_cents; t.cost += cost; t.profit += p;
      const c = (t.byChannel[r.channel] ??= { n: 0, profit: 0 });
      c.n++; c.profit += p;
    }
    return t;
  }, [shown]);

  if (err) return <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{err}</p>;
  if (!rows) return <p role="status" className="animate-pulse text-sm text-zinc-500">Loading…</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <h1>Sales & profit</h1>
        <select className="input ml-auto w-auto" value={year} onChange={(e) => setYear(e.target.value)}>
          <option value="all">All time</option>
          {[...new Set([String(new Date().getFullYear()), ...years])].map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <button className="btn" disabled={sync.busy} onClick={() => runSync(true)}>Preview eBay sales</button>
        <button className="btn" disabled={sync.busy} onClick={() => runSync(false)}>{sync.busy ? "Syncing…" : "Sync eBay sales"}</button>
        <button className="btn" onClick={() => download(`sales-${year}.csv`, toCsv(shown.map((r) => ({
          sold_at: r.sold_at, channel: r.channel, player: r.cards?.player_names, card: r.cards?.card_number, set: r.cards?.set_name,
          price: r.price_cents / 100, fees: r.fees_cents / 100, shipping: r.shipping_cents / 100, cost: (r.cards?.cost_cents ?? 0) / 100,
          profit: (r.price_cents - r.fees_cents - r.shipping_cents - (r.cards?.cost_cents ?? 0)) / 100,
        }))))}>Export CSV</button>
      </div>

      {sync.error && <p className="text-sm text-red-600">{sync.error}</p>}
      {sync.result && (
        <div className="card space-y-2 p-3 text-sm">
          <div className="font-medium">
            {sync.result.dryRun ? "Preview (nothing saved): " : "Synced: "}
            {sync.result.counts.updated} updated · {sync.result.counts.created} created · {sync.result.counts.already_imported} already imported · {sync.result.counts.review} to review
            {sync.result.counts.skipped ? ` · ${sync.result.counts.skipped} skipped` : ""}
          </div>
          <div className="text-xs text-zinc-500">{sync.result.earliestSoldAt ? `Everything eBay still exposes: sales from ${sync.result.earliestSoldAt} to ${sync.result.latestSoldAt}.` : "eBay returned no sales."}</div>
          {sync.result.review.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-amber-800">
              {sync.result.review.map((r) => <li key={r.item_id}>{r.title} · €{r.price.toFixed(2)} · {r.sold_at} — {r.reason ?? "needs a look"} (not imported)</li>)}
            </ul>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          ["Cards sold", String(shown.length)],
          ["Revenue", money(sum.revenue)],
          ["Fees + shipping", money(sum.fees + sum.shipping)],
          ["Card cost", money(sum.cost)],
          ["Profit", money(sum.profit)],
        ].map(([k, v]) => (
          <div key={k} className="stat">
            <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{k}</div>
            <div className={`text-lg font-semibold tabular-nums ${k === "Profit" ? (sum.profit >= 0 ? "text-emerald-700" : "text-red-600") : ""}`}>{v}</div>
          </div>
        ))}
      </div>

      {Object.keys(sum.byChannel).length > 0 && (
        <div className="flex flex-wrap gap-2 text-sm">
          {Object.entries(sum.byChannel).map(([ch, v]) => (
            <span key={ch} className="chip bg-brand-100 px-3 py-1 text-sm text-brand-900">{ch}: {v.n} sold · {money(v.profit)} profit</span>
          ))}
        </div>
      )}

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-brand-100 bg-brand-50 text-left text-xs uppercase tracking-wide text-brand-800">
            <tr>
              <th className="p-2">Date</th><th className="p-2">Card</th><th className="p-2">Channel</th>
              <th className="p-2 text-right">Sold for</th><th className="p-2 text-right">Fees + ship</th>
              <th className="p-2 text-right">Cost</th><th className="p-2 text-right">Profit</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const cost = r.cards?.cost_cents ?? 0;
              const p = r.price_cents - r.fees_cents - r.shipping_cents - cost;
              return (
                <tr key={r.id} className="border-b border-zinc-100 last:border-0">
                  <td className="p-2 whitespace-nowrap">{r.sold_at}</td>
                  <td className="p-2"><Link className="block hover:underline pointer-coarse:py-2" href={`/cards/${r.card_id}`}>{r.cards?.player_names} #{r.cards?.card_number}</Link></td>
                  <td className="p-2">{r.channel}</td>
                  <td className="p-2 text-right tabular-nums">{money(r.price_cents)}</td>
                  <td className="p-2 text-right tabular-nums">{money(r.fees_cents + r.shipping_cents)}</td>
                  <td className="p-2 text-right tabular-nums">{money(cost)}</td>
                  <td className={`p-2 text-right tabular-nums ${p >= 0 ? "text-emerald-700" : "text-red-600"}`}>{money(p)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!shown.length && (
          <div className="empty m-3">
            <span aria-hidden className="empty-icon">💶</span>
            <p className="empty-title">No sales yet</p>
            <p className="empty-text">Record one from a card&apos;s page, or sync your sold items from eBay.</p>
            <Link href="/" className="btn-primary mt-2">Open inventory</Link>
          </div>
        )}
      </div>
    </div>
  );
}
