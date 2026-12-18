"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import {
  ageLabel, hasDiscount, isBuyFlag, isCancelled, isRandomTeam, isUpcomingOrLive, MECHANIC_LABEL, parseBreakId, staleness, wholeBoardRatio,
} from "@/lib/boards";

type Spot = { ask_cents: number | null; sold_cents: number | null; room_cents: number | null; card_cents: number | null; max_bid_cents: number | null };
type Board = {
  id: string; break_id: string; url: string | null; seller: string; title: string | null; product: string; box_kind: string | null; boxes: number;
  mechanic: string; currency: string; starts_at: string | null; sold_out: boolean; box_cost_cents: number | null; status: string | null;
  volatile: boolean; discount: number; priced_at: string; last_ingested_at: string; board_spots: Spot[];
};
type Req = { id: string; break_id: string; url: string | null; status: "waiting" | "priced" | "failed"; reason: string | null; created_at: string };

const REQ_STYLE = { waiting: "bg-amber-100 text-amber-800", priced: "bg-emerald-100 text-emerald-800", failed: "bg-red-100 text-red-800" } as const;

export default function BoardsPage() {
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [requests, setRequests] = useState<Req[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    const [b, r, buys] = await Promise.all([
      supabase.from("boards")
        .select("id, break_id, url, seller, title, product, box_kind, boxes, mechanic, currency, starts_at, sold_out, box_cost_cents, status, volatile, discount, priced_at, last_ingested_at, board_spots(ask_cents, sold_cents, room_cents, card_cents, max_bid_cents)")
        .order("priced_at", { ascending: false }).limit(500),
      supabase.from("board_requests").select("id, break_id, url, status, reason, created_at").order("created_at", { ascending: false }).limit(20),
      supabase.from("board_buys").select("board_id"),
    ]);
    if (b.error) return setError(b.error.message);
    const bought = new Set((buys.data ?? []).map((x) => x.board_id as string));
    const t = Date.now();
    setNow(t);
    // upcoming/live only (owner ruling), plus any board where a spot was bought (a cancelled one must stay visible)
    setBoards((b.data as unknown as Board[]).filter((x) => isUpcomingOrLive(x, t) || bought.has(x.id)));
    setRequests((r.data ?? []) as Req[]);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseBreakId(link);
    if (!parsed) return setMsg({ ok: false, text: "That is not a Whatnot link or break id." });
    const { error } = await supabase.from("board_requests").upsert(
      { break_id: parsed.breakId, url: parsed.url, status: "waiting", reason: null, updated_at: new Date().toISOString() }, { onConflict: "user_id,break_id" });
    if (error) return setMsg({ ok: false, text: error.message });
    setLink("");
    setMsg({ ok: true, text: `Break ${parsed.breakId} is waiting: the harness prices it on its next run.` });
    await load();
  }

  if (error) return <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>;
  if (!boards) return <p role="status" className="animate-pulse text-sm text-zinc-500">Loading boards…</p>;

  const waiting = requests.filter((r) => r.status !== "priced");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
        <h1>Whatnot boards</h1>
        <p className="text-sm text-zinc-500">Upcoming and live boards, priced by the harness every hour.</p>
      </div>

      <form onSubmit={submit} className="card flex flex-wrap items-end gap-2 p-3">
        <div className="min-w-64 flex-1">
          <label className="label" htmlFor="wn-link">Board the harness has not seen yet: paste its Whatnot link</label>
          <input id="wn-link" className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://www.whatnot.com/live/…" />
        </div>
        <button className="btn-primary" disabled={!link.trim()}>Price this board</button>
      </form>
      {msg && <p className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-600"}`}>{msg.text}</p>}
      {!!waiting.length && (
        <ul className="card divide-y divide-zinc-100 text-sm">
          {waiting.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${REQ_STYLE[r.status]}`}>{r.status}</span>
              <span className="font-mono text-xs">{r.break_id}</span>
              {r.reason && <span className="text-red-600">{r.reason}</span>}
              <span className="ml-auto text-xs text-zinc-500">{ageLabel(now - Date.parse(r.created_at))}</span>
            </li>
          ))}
        </ul>
      )}

      {!boards.length ? <div className="empty">
          <span aria-hidden className="empty-icon">🎟️</span>
          <p className="empty-title">No upcoming or live boards yet</p>
          <p className="empty-text">Paste a Whatnot link above and the harness will price it within the hour.</p>
          <a href="#wn-link" className="btn-primary mt-2">Paste a board link</a>
        </div> : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[60rem] text-left text-sm">
            <thead className="border-b border-brand-100 bg-brand-50 text-xs uppercase tracking-wide text-brand-800">
              <tr>
                <th className="px-3 py-2">Seller</th><th className="px-3 py-2">Product</th><th className="px-3 py-2">Boxes</th>
                <th className="px-3 py-2">Starts</th><th className="px-3 py-2">Mechanic</th>
                <th className="px-3 py-2 text-right" title="Total asks ÷ (boxes × box cost)">Board ratio</th>
                <th className="px-3 py-2 text-right">Buys</th><th className="px-3 py-2">Last priced</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {boards.map((b) => {
                const ratio = wholeBoardRatio(b.board_spots, b.boxes, b.box_cost_cents);
                const flags = b.board_spots.filter((s) => isBuyFlag(s, b.discount, b.status)).length;
                const age = staleness(b.last_ingested_at, b.volatile, now);
                return (
                  <tr key={b.id} className={isCancelled(b.status) ? "bg-red-50" : undefined}>
                    <td className="px-3 py-2"><Link href={`/boards/${b.id}`} className="font-semibold text-brand-700 underline">{b.seller}</Link></td>
                    <td className="px-3 py-2">{b.product}{b.box_kind ? ` · ${b.box_kind}` : ""}{b.currency !== "EUR" && <span className="ml-1 rounded bg-sky-100 px-1 text-xs font-semibold text-sky-800">{b.currency}</span>}</td>
                    <td className="px-3 py-2">{b.boxes}</td>
                    <td className="px-3 py-2">{b.starts_at ? new Date(b.starts_at).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "—"}</td>
                    <td className="px-3 py-2">{MECHANIC_LABEL[b.mechanic] ?? b.mechanic}{isRandomTeam(b.mechanic) && <span className="ml-1 rounded bg-violet-100 px-1 text-xs text-violet-800">random</span>}{hasDiscount(b.discount) && <span className="ml-1 text-xs text-zinc-500">−{Math.round(b.discount * 100)}%</span>}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{ratio === null ? "—" : `${ratio.toFixed(2)}×`}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{flags ? <span className="rounded bg-emerald-100 px-1.5 font-semibold text-emerald-800">{flags}</span> : 0}</td>
                    <td className={`px-3 py-2 ${age.stale ? "font-medium text-amber-700" : "text-zinc-600"}`} title={`Priced ${b.priced_at}`}>{ageLabel(age.ageMs)}{age.stale && " ⚠"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-zinc-500">Prices come from the harness; this app never scrapes Whatnot or computes values. Amounts are in each board&apos;s own currency.{" "}
        {boards.some((b) => b.currency !== "EUR") && "Boards in different currencies are never added together."}</p>
    </div>
  );
}
