"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { cardPhotoUrls } from "@/lib/cardPhotos";
import { supabase } from "@/lib/supabase";
import { usePhotoToken } from "@/lib/usePhotoToken";
import { centsToInput, download, MONEY_HINT, money, toCents, toCsv } from "@/lib/format";
import { STATUS_LABEL, type Card, type Channel, type Status } from "@/lib/types";
import {
  BULK_EDIT_STATUSES, cardSalePrice, editFormProblem, outcomeLines, planDelete, planEdit, planMarkSold, pruneSelection, selectAllIds,
  selectedCards, summarize, toggleIds, type Outcome, type SaleMode,
} from "@/lib/massActions";
import { loadGuards, runDelete, runEdit, runMarkSold } from "@/lib/massRun";
import EbayCatalogMatch from "@/components/EbayCatalogMatch";
import { BADGE_TITLE, type PriceBadge } from "@/lib/priceBadge";
import { rowSelected, rowView, type RowView } from "@/lib/inventoryRow";
import { idsForMode, runBulkPrice, unpricedIds, type BulkMode } from "@/lib/bulkPrice";

type SortKey = "estimate" | "player" | "number" | "newest";

export type CardListing = { card_id: string; external_id: string | null; status: string; price_cents: number | null };

async function loadEbayListings(): Promise<Map<string, CardListing>> {
  const { data, error } = await supabase.from("listings").select("card_id, external_id, status, price_cents").eq("channel", "ebay");
  if (error) throw error;
  const m = new Map<string, CardListing>();
  for (const l of (data ?? []) as CardListing[]) {
    const prev = m.get(l.card_id);
    // an active listing outranks a draft for the display link
    if (!prev || (l.status === "active" && prev.status !== "active")) m.set(l.card_id, l);
  }
  return m;
}

async function loadAllCards(): Promise<Card[]> {
  const out: Card[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("cards").select("*").range(from, from + 999).order("created_at").order("id");
    if (error) throw error;
    out.push(...(data as Card[]));
    if (!data || data.length < 1000) return out;
  }
}

const groupKey = (c: Card) =>
  [c.set_name, c.year, c.card_number, c.player_names, c.parallel, c.serial_to, c.serial_number, c.is_auto, c.is_patch, c.status, c.grader, c.grade].join("|");

export default function InventoryPage() {
  const [cards, setCards] = useState<Card[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<Status | "all" | "active">("active");
  const [setName, setSetName] = useState("all");
  const [onlyEbay, setOnlyEbay] = useState(false);
  const [onlyUnmatched, setOnlyUnmatched] = useState(false);
  const [matching, setMatching] = useState<string | null>(null);
  const [onlyGrade, setOnlyGrade] = useState(false);
  const [group, setGroup] = useState(true);
  const [sort, setSort] = useState<SortKey>("estimate");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lotMsg, setLotMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [lotBusy, setLotBusy] = useState(false);
  const [panel, setPanel] = useState<"delete" | "edit" | "sold" | null>(null);
  const [includeSold, setIncludeSold] = useState(false);
  const [editStatus, setEditStatus] = useState<Status | "">("");
  const [editNote, setEditNote] = useState("");
  const [noteMode, setNoteMode] = useState<"replace" | "append">("append");
  const [saleKind, setSaleKind] = useState<SaleMode["kind"]>("card_price");
  const [salePrice, setSalePrice] = useState("");
  const [saleChannel, setSaleChannel] = useState<Channel>("other");
  const [saleDate, setSaleDate] = useState(new Date().toISOString().slice(0, 10));
  const [massBusy, setMassBusy] = useState(false);
  const [massResult, setMassResult] = useState<{ title: string; summary: string; lines: string[]; ok: boolean } | null>(null);

  const [pricing, setPricing] = useState<{ done: number; total: number } | null>(null);
  const [priceMsg, setPriceMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const stopPricing = useRef(false);
  const toPrice = useMemo(() => unpricedIds(cards ?? []), [cards]);

  async function priceAll(mode: BulkMode = "missing") {
    const ids = idsForMode(cards ?? [], mode);
    if (!ids.length || pricing) return;
    stopPricing.current = false;
    setPriceMsg(null);
    setPricing({ done: 0, total: ids.length });
    try {
      const { data } = await supabase.auth.getSession();
      const r = await runBulkPrice(ids, {
        fetchFn: fetch,
        token: data.session?.access_token ?? "",
        sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
        shouldStop: () => stopPricing.current,
        onProgress: (done, total) => setPricing({ done, total }),
      });
      const parts = [`${r.priced} priced`];
      if (r.skipped.length) parts.push(`${r.skipped.length} skipped (${[...new Set(r.skipped.map((s) => s.note))].slice(0, 3).join("; ")})`);
      if (r.stopped) parts.push("stopped");
      if (r.aborted) parts.push(`aborted: ${r.aborted}`);
      setPriceMsg({ ok: !r.aborted && !r.skipped.length, text: parts.join(" · ") });
    } catch (e) {
      setPriceMsg({ ok: false, text: e instanceof Error ? e.message : "The pricing pass failed." });
    } finally {
      setPricing(null);
      await reload();
    }
  }

  const [listings, setListings] = useState<Map<string, CardListing> | null>(null);
  const reload = () => {
    loadAllCards().then(setCards).catch((e) => setError(e.message));
    loadEbayListings().then(setListings).catch(() => setListings(new Map()));
  };
  useEffect(() => { reload(); }, []);

  const sets = useMemo(
    () => [...new Set((cards ?? []).map((c) => [c.year, c.brand, c.set_name].filter(Boolean).join(" ")))].sort(),
    [cards],
  );

  const filtered = useMemo(() => {
    if (!cards) return [];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return cards.filter((c) => {
      if (status === "active" && !(c.status === "in_stock" || c.status === "listed")) return false;
      if (status !== "all" && status !== "active" && c.status !== status) return false;
      if (setName !== "all" && [c.year, c.brand, c.set_name].filter(Boolean).join(" ") !== setName) return false;
      if (onlyEbay && !c.ebay_epid) return false;
      if (onlyUnmatched && c.ebay_epid) return false;
      if (onlyGrade && !(c.grading_candidate === "yes" || c.grading_candidate === "maybe")) return false;
      if (words.length) {
        const hay = [c.player_names, c.card_number, c.parallel, c.team, c.set_name, c.subset, c.serial_to ? `/${c.serial_to}` : ""]
          .join(" ").toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
  }, [cards, q, status, setName, onlyEbay, onlyUnmatched, onlyGrade]);

  const rows = useMemo(() => {
    const groups = new Map<string, Card[]>();
    for (const c of filtered) {
      const k = group ? groupKey(c) : c.id;
      groups.set(k, [...(groups.get(k) ?? []), c]);
    }
    const list = [...groups.values()];
    const cmp: Record<SortKey, (a: Card[], b: Card[]) => number> = {
      estimate: (a, b) => (worth(b[0]) ?? -1) - (worth(a[0]) ?? -1),
      player: (a, b) => a[0].player_names.localeCompare(b[0].player_names),
      number: (a, b) => a[0].card_number.localeCompare(b[0].card_number, undefined, { numeric: true }),
      newest: (a, b) => b[0].created_at.localeCompare(a[0].created_at),
    };
    return list.sort(cmp[sort]);
  }, [filtered, group, sort]);

  // selection is per current view: a card that left the view (filter change, deletion) leaves the selection
  useEffect(() => {
    setSelected((sel) => {
      const next = pruneSelection(sel, filtered.map((c) => c.id));
      return next.size === sel.size ? sel : next;
    });
  }, [filtered]);

  const totals = useMemo(() => {
    const est = filtered.reduce((s, c) => s + (worth(c) ?? 0), 0);
    return { count: filtered.length, est };
  }, [filtered]);

  const picked = selectedCards(filtered, selected);

  function openPanel(next: "delete" | "edit" | "sold") {
    setPanel(panel === next ? null : next);
    setMassResult(null);
    setIncludeSold(false);
  }

  /** Runs one mass action: fresh guards, per-card writes, one summary. Never throws into the UI. */
  async function runMass(title: string, verb: string, go: (cards: Card[], guards: Awaited<ReturnType<typeof loadGuards>>) => Promise<Outcome[]>) {
    setMassBusy(true);
    setMassResult(null);
    try {
      const guards = await loadGuards(supabase, picked);
      const outcomes = await go(picked, guards);
      const summary = summarize(verb, outcomes);
      setMassResult({ title, summary, lines: outcomeLines(outcomes), ok: outcomes.every((o) => o.result === "done") });
      setPanel(null);
      setSelected(new Set());
      await reload();
    } catch (e) {
      setMassResult({ title, summary: `Nothing was changed: ${(e as Error).message}`, lines: [], ok: false });
    } finally {
      setMassBusy(false);
    }
  }

  const doDelete = () =>
    runMass("Delete", "deleted", async (cards, g) => {
      const plan = planDelete(cards, g, { includeSold });
      return [...(await runDelete(supabase, plan.todo)), ...plan.skipped];
    });

  const doEdit = () => {
    const form = { status: editStatus || null, note: editNote.trim() ? { text: editNote, mode: noteMode } : null };
    const problem = editFormProblem(form);
    if (problem) return setMassResult({ title: "Edit", summary: problem, lines: [], ok: false });
    return runMass("Edit", "edited", async (cards, g) => {
      const plan = planEdit(cards, g, form);
      return [...(await runEdit(supabase, plan.todo)), ...plan.skipped];
    });
  };

  const doSold = () => {
    let mode: SaleMode = { kind: saleKind } as SaleMode;
    if (saleKind === "fixed") {
      const cents = toCents(salePrice);
      if (!cents || cents <= 0) return setMassResult({ title: "Mark sold", summary: `${MONEY_HINT}, for example 12.50 (a positive amount).`, lines: [], ok: false });
      mode = { kind: "fixed", cents };
    }
    return runMass("Mark sold", "marked sold", async (cards, g) => {
      const plan = planMarkSold(cards, g, mode);
      return [...(await runMarkSold(supabase, plan.todo, { channel: saleChannel, date: saleDate })), ...plan.skipped];
    });
  };

  async function listAsLot() {
    const picked = (cards ?? []).filter((c) => selected.has(c.id));
    // same rule as lotBlock in lib/lots.ts (not imported: that file pulls in server-only eBay code)
    const blocked = picked.find((c) => c.lot_id || c.status !== "in_stock");
    if (blocked) return alert(`${blocked.player_names} #${blocked.card_number} cannot go in a lot: ${blocked.lot_id ? "it is already in a lot" : "only in-stock cards can"}.`);
    const suggested = picked.reduce((sum, c) => sum + (c.list_price_cents ?? worth(c) ?? 0), 0);
    const answer = window.prompt(`List ${picked.length} cards as ONE eBay lot. Lot price in dollars:`, suggested ? centsToInput(suggested) : "");
    if (answer === null) return;
    const cents = toCents(answer);
    if (!cents || cents <= 0) return alert(`${MONEY_HINT}, for example 120.00 (a positive amount).`);
    setLotBusy(true);
    setLotMsg(null);
    try {
      const token = (await supabase.auth.getSession()).data.session?.access_token ?? "";
      const res = await fetch("/api/lots", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ card_ids: picked.map((c) => c.id), price_cents: cents }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) setLotMsg({ ok: false, text: j.message ?? "Could not create the lot draft." });
      else {
        setLotMsg({ ok: true, text: `Lot draft created: ${j.title}` });
        setSelected(new Set());
        reload();
      }
    } finally {
      setLotBusy(false);
    }
  }

  function exportCsv() {
    const data = filtered.map(({ id, import_batch_id, ...c }) => ({ ...c, id }));
    download(`nfl-inventory-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(data));
  }

  const toggle = (ids: string[]) => setSelected(toggleIds(selected, ids));
  const allIds = filtered.map((c) => c.id);

  if (error) return <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>;
  if (!cards) return <p role="status" className="animate-pulse text-sm text-brand-700">Loading cards…</p>;

  if (!cards.length)
    return (
      <div className="empty mx-auto max-w-lg">
        <span aria-hidden className="empty-icon">🏈</span>
        <h1 className="empty-title">No cards yet</h1>
        <p className="empty-text">Import your existing sheets, or add a card by hand.</p>
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <Link href="/import" className="btn-primary">Import a sheet</Link>
          <Link href="/scan" className="btn">Scan cards</Link>
          <Link href="/cards/new" className="btn">Add a card</Link>
        </div>
      </div>
    );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1>Inventory</h1>
          <p className="text-sm text-zinc-600">Your cards, best value first.</p>
        </div>
        <div className="grid grid-cols-2 gap-3 text-right">
          <div className="stat"><div className="text-xs font-semibold uppercase tracking-wide text-zinc-600">Shown</div><div className="text-xl font-bold tabular-nums text-brand-900">{totals.count}</div></div>
          <div className="stat"><div className="text-xs font-semibold uppercase tracking-wide text-zinc-600">Worth</div><div className="text-xl font-bold tabular-nums text-brand-900">{money(totals.est)}</div></div>
        </div>
      </div>
      <div className="card grid grid-cols-2 gap-3 border-brand-100 p-3 sm:flex sm:flex-wrap sm:items-center">
        <div className="col-span-2 sm:min-w-60 sm:flex-1">
          <label className="label">Search</label>
          <input className="input" type="search" placeholder="Player, card #, parallel, team, /99…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div>
          <label className="label">Status</label>
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="active">In stock + listed</option>
            <option value="all">All</option>
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Set</label>
          <select className="input" value={setName} onChange={(e) => setSetName(e.target.value)}>
            <option value="all">All sets</option>
            {sets.map((s) => <option key={s} value={s}>{s || "(no set)"}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Sort</label>
          <select className="input" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            <option value="estimate">Price (high → low)</option>
            <option value="player">Player</option>
            <option value="number">Card #</option>
            <option value="newest">Newest</option>
          </select>
        </div>
        <div className="col-span-2 flex flex-col text-sm sm:col-span-1 sm:gap-1">
          <label className="tick"><input type="checkbox" checked={onlyEbay} onChange={(e) => setOnlyEbay(e.target.checked)} /> Has eBay ID</label>
          <label className="tick"><input type="checkbox" checked={onlyUnmatched} onChange={(e) => setOnlyUnmatched(e.target.checked)} /> No eBay ID (unmatched)</label>
          <label className="tick"><input type="checkbox" checked={onlyGrade} onChange={(e) => setOnlyGrade(e.target.checked)} /> Grading candidates</label>
        </div>
        <label className="tick col-span-2 text-sm sm:col-span-1"><input type="checkbox" checked={group} onChange={(e) => setGroup(e.target.checked)} /> Group duplicates</label>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-zinc-600">
          <b className="text-zinc-900">{totals.count}</b> cards · worth <b className="text-zinc-900">{money(totals.est)}</b>
        </span>
        <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
          {selected.size > 0 && (
            <>
              <span className="self-center text-zinc-600">{selected.size} selected →</span>
              <button className="btn" disabled={massBusy} onClick={() => openPanel("delete")}>Delete</button>
              <button className="btn" disabled={massBusy} onClick={() => openPanel("edit")}>Edit</button>
              {selected.size >= 2 && <button className="btn-primary" disabled={lotBusy || massBusy} onClick={listAsLot}>{lotBusy ? "Creating lot…" : "Lot"}</button>}
              <button className="btn" disabled={massBusy} onClick={() => openPanel("sold")}>Mark sold</button>
              <button className="btn" onClick={() => setSelected(new Set())}>Clear</button>
            </>
          )}
          {pricing ? (
            <>
              <span className="self-center text-zinc-600">Pricing {Math.min(pricing.done + 1, pricing.total)}/{pricing.total}…</span>
              <button className="btn" onClick={() => { stopPricing.current = true; }}>Stop</button>
            </>
          ) : (
            <>
              {toPrice.length > 0 && <button className="btn" onClick={() => priceAll("missing")}>Price {toPrice.length} cards</button>}
              {(cards?.length ?? 0) > 0 && <button className="btn" onClick={() => priceAll("all")} title="Re-price every card and overwrite its comps with fresh data">Update all comps</button>}
            </>
          )}
          <button className="btn" onClick={() => setSelected(selectAllIds(allIds))} disabled={!allIds.length || selected.size === allIds.length}>Select all {allIds.length} filtered</button>
          <button className="btn" onClick={exportCsv}>Export CSV</button>
        </div>
      </div>

      {priceMsg && <p className={`text-sm ${priceMsg.ok ? "text-emerald-700" : "text-red-600"}`}>{priceMsg.text}</p>}

      {lotMsg && (
        <p className={`text-sm ${lotMsg.ok ? "text-emerald-700" : "text-red-600"}`}>
          {lotMsg.text} {lotMsg.ok && <Link href="/lots" className="underline">Open lots →</Link>}
        </p>
      )}

      {selected.size > 0 && <p className="text-xs text-zinc-600">Selection applies to this view only: changing the search or filters drops cards that are no longer shown.</p>}

      {panel === "delete" && (() => {
        const soldCount = picked.filter((c) => c.status === "sold").length;
        return (
          <div className="card space-y-2 border-red-300 bg-red-50/40 p-4 text-sm">
            <p className="font-semibold">Delete {picked.length} card{picked.length === 1 ? "" : "s"}?</p>
            <p className="text-zinc-600">This cannot be undone. Cards in a live lot or with a live eBay draft are skipped and listed in the summary (checked again right before deleting).</p>
            {soldCount > 0 && (
              <label className="tick items-start text-red-700">
                <input type="checkbox" className="mt-0.5" checked={includeSold} onChange={(e) => setIncludeSold(e.target.checked)} />
                <span>Also delete the {soldCount} sold card{soldCount === 1 ? "" : "s"}. Warning: sold cards are financial records, and deleting one deletes its sale record and its profit.</span>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" disabled={massBusy} onClick={doDelete}>{massBusy ? "Deleting…" : `Yes, delete ${includeSold ? picked.length : picked.length - soldCount} card${(includeSold ? picked.length : picked.length - soldCount) === 1 ? "" : "s"}`}</button>
              <button className="btn" disabled={massBusy} onClick={() => setPanel(null)}>Cancel</button>
            </div>
          </div>
        );
      })()}

      {panel === "edit" && (
        <div className="card space-y-3 p-4 text-sm">
          <p className="font-semibold">Edit {picked.length} card{picked.length === 1 ? "" : "s"}</p>
          <p className="text-xs text-zinc-600">Only shared fields: status and note. Prices are per card by design (use the card page). Leave a field empty to keep it. Sold cards and cards in a live lot keep their status.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="label">Status</label>
              <select className="input" value={editStatus} onChange={(e) => setEditStatus(e.target.value as Status | "")}>
                <option value="">(keep)</option>
                {BULK_EDIT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="label">Note / location</label>
              <input className="input" placeholder="e.g. Box 3, binder 2" value={editNote} onChange={(e) => setEditNote(e.target.value)} />
              <div className="mt-1 flex flex-wrap gap-x-3 text-xs">
                <label className="tick"><input type="radio" checked={noteMode === "append"} onChange={() => setNoteMode("append")} /> add to existing notes</label>
                <label className="tick"><input type="radio" checked={noteMode === "replace"} onChange={() => setNoteMode("replace")} /> replace notes</label>
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            <button className="btn-primary" disabled={massBusy} onClick={doEdit}>{massBusy ? "Applying…" : `Apply to ${picked.length}`}</button>
            <button className="btn" disabled={massBusy} onClick={() => setPanel(null)}>Cancel</button>
          </div>
        </div>
      )}

      {panel === "sold" && (
        <div className="card space-y-3 p-4 text-sm">
          <p className="font-semibold">Mark {picked.length} card{picked.length === 1 ? "" : "s"} sold</p>
          <p className="text-xs text-zinc-600">The sale record drives profit. Cards that already have a sale just change status. Cards in a live lot or with a live eBay draft are skipped.</p>
          <div className="space-y-1">
            <label className="tick items-start"><input type="radio" checked={saleKind === "card_price"} onChange={() => setSaleKind("card_price")} /> Record a sale at each card&apos;s own price (list price, else comp, else estimate; {picked.filter((c) => cardSalePrice(c) === null).length} without a price are skipped)</label>
            <label className="tick flex-wrap"><input type="radio" checked={saleKind === "fixed"} onChange={() => setSaleKind("fixed")} /> Record every sale at one price each:
              <input className="input w-24" inputMode="decimal" placeholder="12.50" value={salePrice} onChange={(e) => setSalePrice(e.target.value)} disabled={saleKind !== "fixed"} />
            </label>
            <label className="tick items-start"><input type="radio" checked={saleKind === "status_only"} onChange={() => setSaleKind("status_only")} /> Status only, no sale record (profit will not count these)</label>
          </div>
          <div className="grid max-w-md gap-2 sm:grid-cols-2">
            <select className="input" value={saleChannel} onChange={(e) => setSaleChannel(e.target.value as Channel)}>
              <option value="ebay">eBay</option><option value="whatnot">Whatnot</option><option value="show">Card show</option><option value="other">Other</option>
            </select>
            <input className="input" type="date" value={saleDate} onChange={(e) => setSaleDate(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <button className="btn-primary" disabled={massBusy} onClick={doSold}>{massBusy ? "Marking…" : `Mark ${picked.length} sold`}</button>
            <button className="btn" disabled={massBusy} onClick={() => setPanel(null)}>Cancel</button>
          </div>
        </div>
      )}

      {massResult && (
        <div className="card space-y-1 p-4 text-sm">
          <p className={`font-semibold ${massResult.ok ? "text-emerald-700" : "text-amber-700"}`}>{massResult.title}: {massResult.summary}</p>
          {massResult.lines.length > 0 && (
            <details open={!massResult.ok}>
              <summary className="tap cursor-pointer text-xs text-zinc-600">Per card ({massResult.lines.length})</summary>
              <ul className="mt-1 max-h-64 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-zinc-700">{massResult.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </details>
          )}
        </div>
      )}

      {(() => {
        const views = rows.map((g) => rowView(g, listings?.get(g[0].id)));
        return (
          <>
            {/* phones: one card per row (below sm) */}
            <ul className="space-y-2.5 sm:hidden">
              {views.map((v, i) => <InventoryCard key={v.id} v={v} userId={userIdOf(rows[i][0])} checked={rowSelected(v, selected)} onToggle={() => toggle(v.ids)} matching={matching === v.id} onMatch={setMatching} onMatched={reload} />)}
            </ul>
            {/* sm and up: the table, same data */}
            <div className="card hidden overflow-hidden overflow-x-auto sm:block">
              <table className="w-full text-sm">
                <thead className="border-b border-brand-100 bg-brand-50 text-left text-xs uppercase tracking-wide text-brand-800">
                  <tr>
                    <th className="w-8 p-2">
                      <label className="flex items-center justify-center pointer-coarse:size-10">
                        <input type="checkbox" className="pointer-coarse:size-5" aria-label="Select all shown" checked={allIds.length > 0 && selected.size === allIds.length} onChange={() => toggle(allIds)} />
                      </label>
                    </th>
                    <th className="p-2">Card</th>
                    <th className="p-2">Player</th>
                    <th className="p-2">Variant</th>
                    <th className="p-2 text-right">Qty</th>
                    <th className="p-2">Status</th>
                    <th className="p-2 text-right">Price</th>
                    <th className="p-2 text-right">Est. price</th>
                    <th className="p-2">eBay</th>
                  </tr>
                </thead>
                <tbody>
                  {views.map((v, i) => <InventoryTableRow key={v.id} v={v} userId={userIdOf(rows[i][0])} checked={rowSelected(v, selected)} onToggle={() => toggle(v.ids)} matching={matching === v.id} onMatch={setMatching} onMatched={reload} />)}
                </tbody>
              </table>
            </div>
            {!views.length && (
              <div className="empty">
                <span aria-hidden className="empty-icon">🔍</span>
                <p className="empty-title">No cards match these filters</p>
                <p className="empty-text">Try a shorter search, or switch Status to “All” to include sold and personal cards.</p>
                <Link href="/cards/new" className="btn mt-2">Add a card instead</Link>
              </div>
            )}
          </>
        );
      })()}
      <ExportLinks />
    </div>
  );
}

const EXPORTS = [
  { label: "Cards CSV", path: "/api/export/cards", file: "cards.csv", type: "text/csv" },
  { label: "Sales CSV", path: "/api/export/sales", file: "sales.csv", type: "text/csv" },
  { label: "Full backup JSON", path: "/api/export/backup", file: "backup.json", type: "application/json" },
];

/** S6: your data is never locked in. The routes need the access token, so each link fetches with it and saves the file. */
function ExportLinks() {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  async function run(e: (typeof EXPORTS)[number]) {
    setBusy(e.path); setErr("");
    try {
      const { data } = await supabase.auth.getSession();
      const res = await fetch(e.path, { headers: { authorization: `Bearer ${data.session?.access_token ?? ""}` } });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? `Export failed (${res.status})`);
      const name = res.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? e.file;
      download(name, await res.text(), e.type);
    } catch (x) {
      setErr(x instanceof Error ? x.message : "Export failed.");
    } finally {
      setBusy(null);
    }
  }
  return (
    <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-zinc-200 pt-3 text-sm text-zinc-500">
      <span>Export &amp; backup:</span>
      {EXPORTS.map((e) => (
        <button key={e.path} type="button" disabled={busy !== null} onClick={() => run(e)} className="tap rounded-md px-2 text-sky-700 underline disabled:opacity-50">
          {busy === e.path ? "Preparing…" : e.label}
        </button>
      ))}
      {err && <span role="alert" className="text-red-700">{err}</span>}
      <ImportBackup />
    </footer>
  );
}

type Pending = { text: string; line: string };

/** S6b: restore from a backup JSON. File picker, then a confirm step with the counts, then the plain result. All-or-nothing on the server. */
function ImportBackup() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function pick(file: File | undefined) {
    setPending(null); setMsg(null);
    if (!file) return;
    const text = await file.text();
    try {
      const b = JSON.parse(text) as Record<string, unknown>;
      const n = (k: string) => (Array.isArray(b[k]) ? (b[k] as unknown[]).length : 0);
      setPending({ text, line: `This adds ${n("cards")} cards, ${n("sales")} sales, ${n("listings")} listings and ${n("value_history")} value-history rows to your inventory.` });
    } catch {
      setMsg({ ok: false, text: "That file is not a backup (it is not JSON). Nothing was restored." });
    }
  }
  async function restore() {
    if (!pending) return;
    setBusy(true);
    try {
      const { data } = await supabase.auth.getSession();
      const res = await fetch("/api/import/backup", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${data.session?.access_token ?? ""}` }, body: pending.text });
      const j = (await res.json().catch(() => null)) as { message?: string; restored?: Record<string, number> } | null;
      if (!res.ok || !j?.restored) throw new Error(j?.message ?? `Restore failed (${res.status}). Nothing was restored.`);
      const r = j.restored;
      setMsg({ ok: true, text: `Restored ${r.cards} cards, ${r.sales} sales, ${r.listings} listings and ${r.value_history} value-history rows.` });
      setPending(null);
    } catch (x) {
      setMsg({ ok: false, text: x instanceof Error ? x.message : "Restore failed. Nothing was restored." });
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <label className="tap cursor-pointer rounded-md px-2 text-sky-700 underline">
        Import backup
        <input type="file" accept="application/json,.json" className="sr-only" disabled={busy} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
      {pending && (
        <>
          <span>{pending.line}</span>
          <button type="button" disabled={busy} onClick={restore} className="tap rounded-md bg-sky-700 px-2 text-white disabled:opacity-50">{busy ? "Restoring…" : "Restore"}</button>
          <button type="button" disabled={busy} onClick={() => setPending(null)} className="tap rounded-md px-2 underline">Cancel</button>
        </>
      )}
      {msg && <span role="alert" className={msg.ok ? "text-green-700" : "text-red-700"}>{msg.text}</span>}
    </span>
  );
}

type RowProps = { v: RowView; userId: string | null; checked: boolean; onToggle: () => void; matching: boolean; onMatch: (id: string | null) => void; onMatched: () => void };


/** S12: one-click catalog match for a card without an ePID (opens the candidate list under the row). */
function MatchButton({ v, matching, onMatch }: Pick<RowProps, "v" | "matching" | "onMatch">) {
  return <button className="tap rounded-lg px-2 text-xs text-brand-700 underline" onClick={() => onMatch(matching ? null : v.id)}>{matching ? "Close" : "Find ePID"}</button>;
}

const userIdOf = (c: Card) => (c as Card & { user_id?: string }).user_id ?? null;

/** Card photo tile (front). No photo base, no user, or a missing file: a plain placeholder, never a broken image. */
function Thumb({ cardId, userId, label, className, photoUrl }: { cardId: string; userId: string | null; label: string; className: string; photoUrl?: string | null }) {
  const pt = usePhotoToken();
  const chain = pt ? [`/api/cards/${cardId}/photo?side=front&pt=${encodeURIComponent(pt)}`, photoUrl ?? null].filter((x): x is string => !!x) : []; // placeholder until the token arrives
  void userId; void process.env.NEXT_PUBLIC_PHOTO_BASE_URL;
  const [idx, setIdx] = useState(0);
  useEffect(() => setIdx(0), [chain.join("|")]);
  const src = chain[idx] ?? null;
  if (!src) return <span aria-hidden className={`${className} grid place-items-center rounded-md border border-dashed border-brand-200 bg-brand-50 text-lg text-brand-300`}>🏈</span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={`${label} front`} loading="lazy" className={`${className} rounded-md border border-zinc-200 bg-zinc-50 object-cover`} onError={() => setIdx((i) => i + 1)} />;
}

const LOT_HINT = "In a lot (a mass action will skip it)";

/** The PRICE column: the comp in bold brand colour, or (no comp yet) the owner's list price, muted. */
function PriceText({ v, className = "" }: { v: RowView; className?: string }) {
  // no badge here: the fallback IS the owner's own listing price, shown right next to the Listing link
  return v.priceIsList
    ? <span className={`${className} text-zinc-500`} title="your listing price">{v.price}</span>
    : <b className={`${className} font-semibold text-brand-900`}>{v.price}</b>;
}

/** "est. 27,24 € - e": the estimate with its source badge, same muted style. */
function EstText({ v, prefix = "" }: { v: RowView; prefix?: string }) {
  const b: PriceBadge | null = v.estimateBadge;
  return <span title={b ? BADGE_TITLE[b] : undefined}>{prefix}{v.estimate}{b ? ` - ${b}` : ""}</span>;
}

function ScpLink({ v }: { v: RowView }) {
  return <a href={v.scpUrl} target="_blank" rel="noreferrer" className="tap text-xs font-medium text-brand-700 underline" title="Search this card on SportsCardsPro">SCP ↗</a>;
}

function Badges({ v }: { v: RowView }) {
  return (
    <>
      <span className={`chip ${v.statusStyle}`}>{v.statusLabel}</span>
      {v.inLot && <span className="chip ml-1 bg-brand-100 text-brand-800">in lot</span>}
    </>
  );
}

function GradeBadge({ v }: { v: RowView }) {
  return v.gradeCandidate ? <span className="chip ml-1.5 bg-foil-300/50 text-amber-900">grade {v.gradeCandidate}</span> : null;
}

/** Phone layout of one inventory row: the select box and the open-card tap stay >= 40 px. */
function InventoryCard({ v, userId, checked, onToggle, matching, onMatch, onMatched }: RowProps) {
  return (
    <li className={`card card-hover flex gap-2 p-2 ${checked ? "border-brand-500 bg-brand-50 ring-1 ring-brand-500" : ""}`}>
      <label className="-m-0.5 flex size-10 shrink-0 items-start justify-center pt-2.5" title={v.inLot ? LOT_HINT : ""}>
        <input type="checkbox" className="size-5" aria-label={`Select ${v.player} #${v.cardNumber}`} checked={checked} onChange={onToggle} />
      </label>
      <Link href={v.href} tabIndex={-1} aria-hidden className="shrink-0"><Thumb cardId={v.id} userId={userId} label={v.player} className="h-24 w-[4.25rem]" photoUrl={v.photoUrl} /></Link>
      <div className="min-w-0 flex-1">
        <Link href={v.href} className="block min-h-10 py-1">
          <span className="block break-words font-semibold text-brand-900">{v.player}{v.qty && <span className="ml-1.5 tabular-nums text-zinc-600">×{v.qty}</span>}</span>
          <span className="block break-words text-xs text-zinc-600">#{v.cardNumber} · {[v.setLine, v.team].filter(Boolean).join(" · ")}</span>
          <span className="block break-words text-sm">{v.variant}<GradeBadge v={v} /></span>
        </Link>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1 text-sm">
          <span><Badges v={v} /></span>
          <span className="tabular-nums"><PriceText v={v} className="text-base" /> <span className="text-xs text-zinc-600"><EstText v={v} prefix="est. " /></span></span>
          {v.ebayUrl && <a href={v.ebayUrl} target="_blank" rel="noreferrer" className="tap text-xs font-medium text-brand-700 underline" title="Your eBay listing">Listing{v.ebayPrice ? ` · ${v.ebayPrice}` : ""} ↗</a>}
          {v.ebayCatalog && <span className="chip bg-emerald-50 text-emerald-700" title={v.ebayTitle}>catalog ✓</span>}
          {!v.ebayCatalog && <MatchButton v={v} matching={matching} onMatch={onMatch} />}
          <ScpLink v={v} />
          <Link href={v.href} className="tap ml-auto rounded-lg bg-brand-50 px-3 font-medium text-brand-700">Open</Link>
        </div>
        {matching && <div className="pb-2"><EbayCatalogMatch cardId={v.id} alsoIds={v.ids} onConfirmed={() => { onMatch(null); onMatched(); }} /></div>}
      </div>
    </li>
  );
}

/** Table layout (sm and up) of the same row. */
function InventoryTableRow({ v, userId, checked, onToggle, matching, onMatch, onMatched }: RowProps) {
  return (
    <>
    <tr className={`border-b border-zinc-100 last:border-0 hover:bg-brand-50/60 ${checked ? "bg-brand-50" : ""}`}>
      <td className="p-2">
        <label className="flex items-center justify-center pointer-coarse:size-10" title={v.inLot ? LOT_HINT : ""}>
          <input type="checkbox" className="pointer-coarse:size-5" aria-label={`Select ${v.player} #${v.cardNumber}`} checked={checked} onChange={onToggle} />
        </label>
      </td>
      <td className="whitespace-nowrap p-2">
        <Link href={v.href} className="flex items-center gap-3 pointer-coarse:py-1">
          <Thumb cardId={v.id} userId={userId} label={v.player} className="h-14 w-10 shrink-0" photoUrl={v.photoUrl} />
          <span><span className="block font-semibold text-brand-800 hover:underline">#{v.cardNumber}</span><span className="block text-xs text-zinc-600">{v.setLine}</span></span>
        </Link>
      </td>
      <td className="p-2">
        <Link href={v.href} className="block font-medium hover:underline pointer-coarse:py-2.5">{v.player}</Link>
        <div className="text-xs text-zinc-600">{v.team}</div>
      </td>
      <td className="p-2">{v.variant}<GradeBadge v={v} /></td>
      <td className="p-2 text-right tabular-nums">{v.qty ? `×${v.qty}` : ""}</td>
      <td className="p-2"><Badges v={v} /></td>
      <td className="p-2 text-right text-base tabular-nums"><PriceText v={v} /></td>
      <td className="p-2 text-right tabular-nums text-zinc-600"><EstText v={v} /></td>
      <td className="p-2">
        {v.ebayUrl && <a href={v.ebayUrl} target="_blank" rel="noreferrer" className="tap text-xs font-medium text-brand-700 underline" title="Your eBay listing">Listing{v.ebayPrice ? ` · ${v.ebayPrice}` : ""} ↗</a>}
        {v.ebayCatalog && <span className="chip bg-emerald-50 text-emerald-700" title={v.ebayTitle}>catalog ✓</span>}
        {!v.ebayCatalog && <MatchButton v={v} matching={matching} onMatch={onMatch} />}
        <ScpLink v={v} />
      </td>
    </tr>
    {matching && <tr className="border-b border-zinc-100 bg-zinc-50"><td colSpan={9} className="p-3"><div className="max-w-xl"><EbayCatalogMatch cardId={v.id} alsoIds={v.ids} onConfirmed={() => { onMatch(null); onMatched(); }} /></div></td></tr>}
    </>
  );
}

/** What a card is worth: the last eBay comp, else the estimate. */
function worth(c: Card): number | null {
  return c.comp_cents ?? c.estimate_cents;
}
