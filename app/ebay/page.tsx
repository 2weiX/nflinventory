"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { money } from "@/lib/format";
import { runBulkPrice, unpricedIds } from "@/lib/bulkPrice";
import type { DraftRow } from "./EbayDrafts";

/** "12,50" or "12.50" euros -> integer cents (the edge conversion); null when it is not a positive amount. */
function eurosToCents(text: string): number | null {
  const m = text.trim().replace(/\s|€/g, "").replace(",", ".").match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0);
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
}

const authHeader = async () => ({ authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token ?? ""}` });

type Alert = { id: string; message: string; created_at: string };
type Conn = {
  connected: boolean; ebay_username?: string; ebay_user_id?: string; connected_at?: string;
  refresh_expires_at?: string | null; refresh_status?: "ok" | "soon" | "expired" | "unknown" | null; alerts?: Alert[];
};
type Drafts = { checked: number; dropped: string[]; live: string[]; failed: number };

export default function EbayPage() {
  const [conn, setConn] = useState<Conn | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "working" | "error">("loading");
  const [message, setMessage] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [draftRows, setDraftRows] = useState<DraftRow[] | null>(null);
  const [draftsError, setDraftsError] = useState<string | null>(null);

  const loadDrafts = useCallback(async () => {
    try {
      const res = await fetch("/api/ebay/drafts", { headers: await authHeader() });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error();
      setDraftRows((j as { drafts: DraftRow[] }).drafts ?? []);
      setDraftsError(null);
    } catch {
      setDraftsError("Could not read your drafts.");
    }
  }, []);

  useEffect(() => {
    // the callback redirects back with ?ebay=<result>: show it instead of failing silently
    const p = new URLSearchParams(window.location.search);
    const result = p.get("ebay");
    if (result && result !== "connected") setMessage(`The last connection attempt failed: ${result}`);
  }, []);

  const load = useCallback(async () => {
    setState("loading");
    void loadDrafts();
    try {
      const res = await fetch("/api/ebay/status", { headers: await authHeader() });
      const j = await res.json().catch(() => ({}));
      setConn(j as Conn);
      setState("idle");
      if ((j as Conn).connected) {
        // a draft deleted in Seller Hub must not linger here: re-check the local drafts against eBay
        const r = await fetch("/api/ebay/draft/refresh", { method: "POST", headers: await authHeader() }).catch(() => null);
        if (r?.ok) { setDrafts(await r.json()); void loadDrafts(); } // dead drafts were just dropped: show what is left
      }
    } catch {
      setState("error");
      setMessage("Could not read the connection state.");
    }
  }, [loadDrafts]);

  useEffect(() => { void load(); }, [load]);

  const connect = useCallback(async () => {
    setState("working");
    setMessage(null);
    const res = await fetch("/api/ebay/auth/start?return=/ebay", { headers: await authHeader() });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.url) window.location.href = j.url as string;
    else { setState("error"); setMessage(j.message ?? "Could not start the eBay connection."); }
  }, []);

  const importListings = useCallback(async () => {
    setState("working");
    setMessage(null);
    try {
      const res = await fetch("/api/ebay/import-listings", { method: "POST", headers: await authHeader() });
      const j = await res.json().catch(() => ({}));
      if (res.ok) {
        const v = process.env.NEXT_PUBLIC_VERSION ?? (document.documentElement.dataset.version ?? "");
      const base = `eBay import (v${v}): ${j.imported} imported, ${j.linked} linked, ${j.skipped} skipped.${j.healed ? ` ${j.healed} cards got their eBay identity.` : ""}${j.truncated ? " More offers exist than one run reads." : ""}${j.skipped ? ` ${(j.notes as string[]).slice(0, 6).join(" · ")}` : ""}`;
        setMessage(base);
        // the busy state stays on while the pricing pass runs, so the import cannot be started twice
        // auto-price the cards this run created or linked that have no price yet; failures only append a note, the import stands
        // only cards still missing both comp and estimate: an existing comp is overwritten solely by "Update all comps"
        const touched = Array.isArray(j.cardIds) ? (j.cardIds as string[]) : [];
        let ids: string[] = [];
        if (touched.length) {
          try {
            const { data, error } = await supabase.from("cards").select("id, comp_cents, estimate_cents").in("id", touched);
            if (error) throw new Error(error.message);
            ids = unpricedIds(data ?? []);
          } catch (e) {
            setMessage(`${base} Pricing skipped: ${e instanceof Error ? e.message : "could not read the cards"}. Use "Price N cards" on the inventory page.`);
          }
        }
        if (ids.length) {
          try {
            const token = (await supabase.auth.getSession()).data.session?.access_token ?? "";
            const r = await runBulkPrice(ids, {
              fetchFn: fetch, token,
              sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
              onProgress: (done, total) => setMessage(`${base} Pricing ${Math.min(done + 1, total)}/${total}…`),
            });
            const notes = [...new Set(r.skipped.map((x) => x.note))].slice(0, 3).join("; ");
            setMessage(`${base} Priced ${r.priced}/${ids.length} cards.${r.skipped.length ? ` ${r.skipped.length} skipped (${notes}).` : ""}${r.aborted ? ` Pricing stopped: ${r.aborted}.` : ""}`);
          } catch (e) {
            setMessage(`${base} Pricing failed: ${e instanceof Error ? e.message : "unknown error"}. Use "Price N cards" on the inventory page.`);
          }
        }
        setState("idle");
      } else { setState("error"); setMessage(j.message ?? "The eBay import failed."); }
    } catch {
      setState("error");
      setMessage("The eBay import failed.");
    }
  }, []);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // S27: edit / delete a draft; the answer goes through the page's message line, then the list reloads
  const manageDraft = useCallback(async (id: string, req: () => Promise<Response>, done: (j: Record<string, unknown>) => string) => {
    setBusyId(id);
    setMessage(null);
    try {
      const res = await req();
      const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok) { setEditingId(null); setConfirmingId(null); setMessage(done(j)); setState("idle"); }
      else { setState("error"); setMessage((j.message as string) ?? "That did not work."); }
    } catch {
      setState("error");
      setMessage("That did not work. Check your connection and try again.");
    } finally {
      setBusyId(null);
      void loadDrafts();
    }
  }, [loadDrafts]);

  const saveDraft = (id: string, changes: { price_cents?: number; title?: string }) => void manageDraft(id,
    async () => fetch("/api/ebay/drafts", { method: "PATCH", headers: { ...(await authHeader()), "content-type": "application/json" }, body: JSON.stringify({ id, ...changes }) }),
    () => "eBay draft updated.");
  const deleteDraft = (id: string) => void manageDraft(id,
    async () => fetch(`/api/ebay/drafts?id=${encodeURIComponent(id)}`, { method: "DELETE", headers: await authHeader() }),
    (j) => (j.ebayOfferDeleted ? "Draft deleted on eBay and removed here." : "Draft removed here."));

  const draftItem = (d: DraftRow) => {
    const c = d.card;
    const what = c
      ? [c.player_names, [c.year, c.set_name].filter(Boolean).join(" "), c.card_number ? `#${c.card_number}` : null, c.parallel].filter(Boolean).join(" · ")
      : d.title ?? "Unknown card";
    const busy = busyId === d.id;
    const head = (
      <div className="min-w-0 flex-1 break-words">
        <p className="font-medium">{what}</p>
        <p className="text-xs text-zinc-500">{new Date(d.created_at).toLocaleDateString()} · offer {d.external_id ?? "—"}</p>
      </div>
    );
    const li = "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm";
    if (editingId === d.id) {
      return (
        <li key={d.id} className={li} data-draft={d.id}>
          {head}
          <form className="flex w-full flex-wrap items-center gap-2" onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const priceText = String(f.get("price") ?? "");
            const cents = eurosToCents(priceText);
            const title = String(f.get("title") ?? "").trim();
            const changes: { price_cents?: number; title?: string } = {};
            if (cents !== null && cents !== d.price_cents) changes.price_cents = cents;
            if (title && title !== (d.title ?? "")) changes.title = title;
            if (cents === null && priceText.trim()) return saveDraft(d.id, { price_cents: 0 }); // let the server say why
            if (!Object.keys(changes).length) return setEditingId(null);
            saveDraft(d.id, changes);
          }}>
            <input name="title" defaultValue={d.title ?? ""} maxLength={80} aria-label="Title" placeholder="Title" className="min-w-0 flex-1 rounded border border-zinc-300 px-2 py-1" />
            <input name="price" defaultValue={d.price_cents === null ? "" : (d.price_cents / 100).toFixed(2)} inputMode="decimal" aria-label="Price in euros" className="w-24 rounded border border-zinc-300 px-2 py-1 tabular-nums" />
            <span className="text-xs text-zinc-500">€</span>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => setEditingId(null)}>Cancel</button>
          </form>
        </li>
      );
    }
    if (confirmingId === d.id) {
      return (
        <li key={d.id} className={li} data-draft={d.id}>
          {head}
          <div className="flex items-center gap-2">
            <span className="text-red-700">Delete this draft on eBay?</span>
            <button type="button" className="btn" disabled={busy} onClick={() => deleteDraft(d.id)}>{busy ? "Deleting…" : "Yes, delete"}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => setConfirmingId(null)}>Keep</button>
          </div>
        </li>
      );
    }
    return (
      <li key={d.id} className={li} data-draft={d.id}>
        {head}
        <span className="tabular-nums">{money(d.price_cents)}</span>
        <div className="flex items-center gap-2">
          <button type="button" className="tap underline" disabled={busy} onClick={() => { setEditingId(d.id); setConfirmingId(null); }}>Edit</button>
          <button type="button" className="tap underline text-red-700" disabled={busy} onClick={() => { setConfirmingId(d.id); setEditingId(null); }}>Delete</button>
        </div>
      </li>
    );
  };

  const dismiss = useCallback(async (id: string) => {
    await supabase.from("ebay_alerts").update({ resolved_at: new Date().toISOString() }).eq("id", id);
    setConn((c) => (c ? { ...c, alerts: (c.alerts ?? []).filter((a) => a.id !== id) } : c));
  }, []);

  const f = state === "loading" || state === "working";

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1>eBay connection</h1>
      <p className="text-sm text-zinc-500">
        The signed-in user connects its own eBay seller account. The grant is stored per user and
        is what the eBay MCP on the harness uses for that seller.
      </p>
      {(conn?.alerts ?? []).map((a) => (
        <div key={a.id} role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800 space-y-2">
          <p className="font-semibold">Needs your attention · {new Date(a.created_at).toLocaleString()}</p>
          <p>{a.message}</p>
          <button className="btn" onClick={() => void dismiss(a.id)}>Dismiss</button>
        </div>
      ))}
      <div className="card p-4 space-y-3">
        {conn?.connected ? (
          <>
            <p className="text-sm text-emerald-700">
              Connected as <span className="font-semibold">{conn.ebay_username ?? conn.ebay_user_id}</span>
              {conn.connected_at ? ` · since ${new Date(conn.connected_at).toLocaleDateString()}` : ""}
            </p>
            {conn.refresh_status === "soon" && conn.refresh_expires_at && (
              <p className="text-sm text-amber-700">
                The connection lapses on {new Date(conn.refresh_expires_at).toLocaleDateString()}. Reconnect before then.
              </p>
            )}
            {conn.refresh_status === "expired" && (
              <p className="text-sm text-red-700">The connection has lapsed. Reconnect to keep making drafts.</p>
            )}
            {drafts && drafts.dropped.length > 0 && (
              <p className="text-sm text-zinc-600">
                {drafts.dropped.length} draft{drafts.dropped.length === 1 ? " was" : "s were"} deleted in Seller Hub and removed here.
              </p>
            )}
            {drafts && drafts.failed > 0 && (
              <p className="text-sm text-amber-700">Could not check {drafts.failed} draft{drafts.failed === 1 ? "" : "s"} against eBay just now; they are unchanged.</p>
            )}
            <button className="btn-primary" disabled={f} onClick={importListings}>
              Import my eBay listings
            </button>
            <p className="text-xs text-zinc-500">
              Reads your offers from eBay (nothing is published or changed there) and adds them here.
              Running it again never creates duplicates.
            </p>
            <button className="btn" disabled={f} onClick={connect}>
              Reconnect (new consent)
            </button>
            <p className="text-xs text-zinc-500">
              Reconnecting replaces the stored grant. Use it when eBay expires the token or when the
              scopes need to change.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm text-zinc-600">Not connected.</p>
            <button className="btn-primary w-full justify-center" disabled={f} onClick={connect}>
              Connect with eBay
            </button>
          </>
        )}
        {message && <p className={`text-sm ${state === "error" || !/^(eBay import:|eBay draft updated|Draft )/.test(message) ? "text-red-700" : "text-emerald-700"}`}>{message}</p>}
        {state === "error" && !message && <p className="text-sm text-red-700">eBay is not configured on the server (missing EBAY_* settings).</p>}
      </div>
      <section className="card p-4 space-y-2">
        <h2 className="text-base font-semibold">Your drafts</h2>
        {draftsError ? <p className="text-sm text-red-700">{draftsError}</p>
          : draftRows === null ? <p className="text-sm text-zinc-500">Loading drafts…</p>
          : draftRows.length === 0 ? (
            <div className="empty border-0 bg-transparent py-6">
              <span aria-hidden className="empty-icon">🏷️</span>
              <p className="empty-text">No eBay drafts.</p>
              <a className="btn-primary mt-1" href="/">Pick a card to draft</a>
            </div>
          ) : <ul className="divide-y divide-zinc-100">{draftRows.map(draftItem)}</ul>}
      </section>
      <p className="text-xs text-zinc-500">
        The consent happens on ebay.com; this app only receives and stores the token, encrypted.
        Nothing here places orders or moves money.
      </p>
    </div>
  );
}
