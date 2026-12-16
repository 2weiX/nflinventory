"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { toCents } from "@/lib/format";
import {
  ageLabel, edge, effectiveAsk, hasDiscount, isBuyFlag, isCancelled, isRandomTeam, isUnpriced, maxBid, MECHANIC_LABEL, moneyIn, sortByEdge, staleness, wholeBoardRatio,
} from "@/lib/boards";

type Board = {
  id: string; break_id: string; url: string | null; seller: string; title: string | null; product: string; box_kind: string | null; boxes: number;
  mechanic: string; currency: string; starts_at: string | null; box_cost_cents: number | null; model: string | null; priced_at: string; status: string | null;
  volatile: boolean; classification: string | null; discount: number; last_ingested_at: string;
};
type Spot = {
  idx: number; name: string; kind: string; product: string | null; ask_cents: number | null; sold_cents: number | null; room_cents: number | null;
  room_n: number | null; card_cents: number | null; card_coverage: number | null; max_bid_cents: number | null;
};
type Buy = { spot_idx: number; price_cents: number; refund_confirmed: boolean };

export default function BoardPage() {
  const { id } = useParams<{ id: string }>();
  const [board, setBoard] = useState<Board | null>(null);
  const [spots, setSpots] = useState<Spot[]>([]);
  const [buys, setBuys] = useState<Map<number, Buy>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [b, s, y] = await Promise.all([
      supabase.from("boards").select("*").eq("id", id).maybeSingle(),
      supabase.from("board_spots").select("idx, name, kind, product, ask_cents, sold_cents, room_cents, room_n, card_cents, card_coverage, max_bid_cents").eq("board_id", id).order("idx"),
      supabase.from("board_buys").select("spot_idx, price_cents, refund_confirmed").eq("board_id", id),
    ]);
    if (b.error || s.error || y.error) return setError((b.error ?? s.error ?? y.error)!.message);
    if (!b.data) return setError("Board not found.");
    setNow(Date.now());
    setBoard(b.data as Board);
    setSpots(s.data as Spot[]);
    setBuys(new Map((y.data as Buy[]).map((x) => [x.spot_idx, x])));
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const sorted = useMemo(() => (board ? sortByEdge(spots, board.discount) : []), [board, spots]);

  async function markBought(s: Spot) {
    if (!board) return;
    const shown = effectiveAsk(s.sold_cents ?? s.ask_cents, s.sold_cents === null ? board.discount : 0);
    const answer = window.prompt(`Price you paid for spot #${s.idx + 1} (${s.name}), in ${board.currency}:`, shown === null ? "" : (shown / 100).toFixed(2));
    if (answer === null) return;
    const cents = toCents(answer);
    if (cents === null) return setMsg("Enter the price as a number such as 24.50.");
    const { error } = await supabase.from("board_buys").upsert({ board_id: board.id, spot_idx: s.idx, price_cents: cents }, { onConflict: "board_id,spot_idx" });
    setMsg(error ? error.message : null);
    await load();
  }
  async function unbuy(s: Spot) {
    if (!window.confirm(`Remove the purchase record for spot #${s.idx + 1}?`)) return;
    const { error } = await supabase.from("board_buys").delete().eq("board_id", id).eq("spot_idx", s.idx);
    setMsg(error ? error.message : null);
    await load();
  }
  async function confirmRefund(s: Spot, value: boolean) {
    const { error } = await supabase.from("board_buys").update({ refund_confirmed: value }).eq("board_id", id).eq("spot_idx", s.idx);
    setMsg(error ? error.message : null);
    await load();
  }

  if (error) return <p className="text-red-600">{error}</p>;
  if (!board) return <p className="text-sm text-zinc-500">Loading board…</p>;

  const cur = board.currency;
  const age = staleness(board.last_ingested_at, board.volatile, now);
  const cancelled = isCancelled(board.status);
  const ratio = wholeBoardRatio(spots, board.boxes, board.box_cost_cents);
  const flags = spots.filter((s) => isBuyFlag(s, board.discount, board.status)).length;
  const bought = spots.filter((s) => buys.has(s.idx));
  // A bought spot on a cancelled board never ran: it is never spend or future profit, confirmed refund or not.
  // Unconfirmed ones are shown separately as money still owed back.
  const spent = cancelled ? 0 : bought.reduce((n, s) => n + buys.get(s.idx)!.price_cents, 0);
  const owed = cancelled ? bought.filter((s) => !buys.get(s.idx)!.refund_confirmed).reduce((n, s) => n + buys.get(s.idx)!.price_cents, 0) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link href="/boards" className="tap text-sm underline">← Boards</Link>
        <h1 className="text-lg font-semibold">{board.seller} · {board.product}{board.box_kind ? ` · ${board.box_kind}` : ""}</h1>
        {board.url && <a href={board.url} target="_blank" rel="noreferrer" className="tap text-sm underline">Open on Whatnot</a>}
      </div>
      {board.title && <p className="text-sm text-zinc-600">{board.title}</p>}

      {age.stale && (
        <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          ⚠ Data age: last price push {ageLabel(age.ageMs)} (limit {board.volatile ? "15 minutes, this board was priced while live" : "2 hours"}). These numbers may not be current
          {board.url ? ": check the board itself on Whatnot." : "."}
        </p>
      )}
      {cancelled && <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">This board was cancelled or refunded. Spots you bought there never ran: they do not count as spend or profit. Confirm the refund once the money is back.</p>}

      <dl className="card grid grid-cols-2 gap-x-6 gap-y-2 p-3 text-sm sm:grid-cols-4">
        <div><dt className="label">Mechanic</dt><dd>{MECHANIC_LABEL[board.mechanic] ?? board.mechanic}{isRandomTeam(board.mechanic) && <span className="ml-1 rounded bg-violet-100 px-1 text-xs text-violet-800">random team</span>}</dd></div>
        <div><dt className="label">Boxes</dt><dd>{board.boxes}{board.box_cost_cents !== null && ` × ${moneyIn(board.box_cost_cents, cur)}`}</dd></div>
        <div><dt className="label">Currency</dt><dd className={cur === "EUR" ? "" : "font-semibold text-sky-800"}>{cur}</dd></div>
        <div><dt className="label">Starts</dt><dd>{board.starts_at ? new Date(board.starts_at).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "—"}</dd></div>
        <div><dt className="label">Board ratio</dt><dd>{ratio === null ? "—" : `${ratio.toFixed(2)}×`}</dd></div>
        <div><dt className="label">Buy flags</dt><dd>{flags}</dd></div>
        <div><dt className="label">Pricing model</dt><dd className="truncate" title={board.model ?? ""}>{board.model ?? "—"}</dd></div>
        <div><dt className="label">Last priced</dt><dd>{ageLabel(age.ageMs)}</dd></div>
        {hasDiscount(board.discount) && <div><dt className="label">Standing discount</dt><dd>{Math.round(board.discount * 100)}% (effective ask shown)</dd></div>}
        {board.classification && <div><dt className="label">Spot classification</dt><dd>{board.classification === "hand-veto" ? "hand-checked" : "inferred from category (lower confidence)"}</dd></div>}
        {!!bought.length && <div><dt className="label">Spent on this board</dt><dd>{moneyIn(spent, cur)}</dd></div>}
        {owed > 0 && <div><dt className="label">Refund outstanding</dt><dd>{moneyIn(owed, cur)}</dd></div>}
      </dl>
      {msg && <p className="text-sm text-red-600">{msg}</p>}

      <div className="card overflow-x-auto">
        <table className="w-full min-w-[56rem] text-left text-sm">
          <thead className="border-b border-zinc-200 text-xs text-zinc-500">
            <tr>
              <th className="px-3 py-2">#</th><th className="px-3 py-2">Spot</th><th className="px-3 py-2 text-right">Ask / sold</th>
              <th className="px-3 py-2 text-right">Room price</th><th className="px-3 py-2 text-right">Card value</th><th className="px-3 py-2 text-right">Max bid</th>
              <th className="px-3 py-2 text-right">Edge</th><th className="px-3 py-2">Flag</th><th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {sorted.map((s) => {
              const flag = isBuyFlag(s, board.discount, board.status);
              const e = edge(s, board.discount);
              const eff = effectiveAsk(s.ask_cents, board.discount);
              const buy = buys.get(s.idx);
              const shownBid = maxBid(s);
              return (
                <tr key={s.idx} className={flag ? "bg-emerald-50" : undefined}>
                  <td className="px-3 py-2 text-zinc-500 tabular-nums">{s.idx + 1}</td>
                  <td className="px-3 py-2">{s.name || "—"}<span className="ml-1 text-xs text-zinc-500">{s.kind}</span>{s.product && s.product !== board.product && <span className="ml-1 text-xs text-zinc-500">({s.product})</span>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {s.sold_cents !== null ? <>{moneyIn(s.sold_cents, cur)} <span className="text-xs text-zinc-500">sold</span></> : hasDiscount(board.discount) && s.ask_cents !== null
                      ? <>{moneyIn(eff, cur)} <span className="text-xs text-zinc-500 line-through">{moneyIn(s.ask_cents, cur)}</span></> : moneyIn(s.ask_cents, cur)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{moneyIn(s.room_cents, cur)}{s.room_n !== null && <span className="ml-1 text-xs text-zinc-500" title="boards behind the room price">n={s.room_n}</span>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{isUnpriced(s) ? <span className="text-zinc-500">unpriced</span> : <>{moneyIn(s.card_cents, cur)}{s.card_coverage !== null && <span className="ml-1 text-xs text-zinc-500">{Math.round(s.card_coverage * 100)}%</span>}</>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{moneyIn(shownBid, cur)}{s.max_bid_cents === null && shownBid !== null && <span className="ml-1 text-xs text-zinc-500" title="no max bid from the harness: room price minus a margin">est.</span>}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${e !== null && e > 0 ? "text-emerald-700" : "text-zinc-600"}`}>{e === null ? "—" : (e > 0 ? "+" : "") + moneyIn(e, cur)}</td>
                  <td className="px-3 py-2">{flag ? <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-semibold text-emerald-800">good buy</span> : ""}</td>
                  <td className="px-3 py-2 text-right">
                    {buy ? (
                      <span className="text-xs">
                        bought {moneyIn(buy.price_cents, cur)}
                        {cancelled && (buy.refund_confirmed
                          ? <> · refund confirmed <button className="underline" onClick={() => confirmRefund(s, false)}>undo</button></>
                          : <> · <span className="font-medium text-red-700">refunded / never ran</span> <button className="underline" onClick={() => confirmRefund(s, true)}>money is back</button></>)}
                        {" "}<button className="underline" onClick={() => unbuy(s)}>remove</button>
                      </span>
                    ) : <button className="btn" onClick={() => markBought(s)}>I bought this spot</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-zinc-500">Sorted by edge (max bid − {hasDiscount(board.discount) ? "effective " : ""}ask). Spots are numbered by their place on the board. Money is in {cur}, as sent by the harness.</p>
    </div>
  );
}
