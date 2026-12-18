"use client";

// S12: look up eBay catalog candidates for one card, show each with its title and aspects, and save the
// one the owner picks. Nothing is ever assigned without the click on "Use this ePID".

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import type { Candidate, LookupResult } from "@/lib/ebayCatalog";

type State =
  | { kind: "idle" | "working" }
  | { kind: "found"; result: LookupResult }
  | { kind: "connect" }
  | { kind: "error"; message: string };

/** `alsoIds`: identical duplicate copies (a grouped inventory row) that get the same ePID on confirm. */
export default function EbayCatalogMatch({ cardId, alsoIds = [], onConfirmed }: { cardId: string; alsoIds?: string[]; onConfirmed: (epid: string, title: string) => void }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const token = async () => (await supabase.auth.getSession()).data.session?.access_token ?? "";

  async function find() {
    setState({ kind: "working" });
    setSaveError(null);
    try {
      const res = await fetch("/api/ebay/catalog", { method: "POST", headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" }, body: JSON.stringify({ card_id: cardId }) });
      const j = await res.json().catch(() => ({}));
      if (res.ok) return setState({ kind: "found", result: j as LookupResult });
      setState(j.error === "not_connected" ? { kind: "connect" } : { kind: "error", message: j.message ?? "Could not look the card up on eBay." });
    } catch {
      setState({ kind: "error", message: "Could not reach the server. Try again." });
    }
  }

  async function connect() {
    const res = await fetch(`/api/ebay/auth/start?return=${encodeURIComponent(window.location.pathname)}`, { headers: { authorization: `Bearer ${await token()}` } });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.url) window.location.href = j.url;
    else setState({ kind: "error", message: j.message ?? "Could not start the eBay connection." });
  }

  async function confirm(c: Candidate) {
    setSaving(c.epid);
    setSaveError(null);
    // Only cards still without an ePID are written, so a stale grouped row can't overwrite an existing match.
    const { data, error } = await supabase.from("cards").update({ ebay_epid: c.epid, ebay_catalog_title: c.title }).in("id", [...new Set([cardId, ...alsoIds])]).is("ebay_epid", null).select("id");
    setSaving(null);
    if (error) return setSaveError(`Could not save the ePID: ${error.message}`);
    if (!data?.some((r) => r.id === cardId)) return setSaveError("Could not save the ePID: this card was not updated (it may already have a match, or was removed). Reload and try again.");
    onConfirmed(c.epid, c.title);
  }

  return (
    <div className="space-y-2">
      <button className="btn w-full justify-center" disabled={state.kind === "working"} onClick={find}>
        {state.kind === "working" ? "Searching eBay…" : state.kind === "found" ? "Search again" : "Find eBay catalog match"}
      </button>
      {state.kind === "connect" && <p className="text-xs text-amber-700">Connect your eBay account first. <button className="underline" onClick={connect}>Connect eBay</button></p>}
      {state.kind === "error" && <p className="text-xs text-red-600">{state.message}</p>}
      {saveError && <p className="text-xs text-red-600">{saveError}</p>}
      {state.kind === "found" && (
        <div className="space-y-2">
          {state.result.warnings.map((w) => <p key={w} className="text-xs text-amber-700">{w}</p>)}
          {state.result.notes.map((n) => <p key={n} className="text-xs text-zinc-500">{n}</p>)}
          {state.result.candidates.length > 0 && <p className="text-xs text-zinc-500">Check each match against the card, then confirm one. Nothing is saved until you do.</p>}
          <ul className="space-y-2">
            {state.result.candidates.map((c) => (
              <li key={c.epid} className="rounded-md border border-zinc-200 p-2 text-xs">
                <p className="break-words font-medium">{c.title}</p>
                <p className="text-zinc-500">ePID {c.epid} · {c.source === "catalog" ? "catalog product" : "from a listing"} · matches: {c.hits.join(", ") || "none"}</p>
                {c.aspects.length > 0 && (
                  <p className="mt-1 break-words text-zinc-600">{c.aspects.map((a) => `${a.name}: ${a.values.join(", ")}`).join(" · ")}</p>
                )}
                {c.unresolved && <p className="mt-1 text-amber-700">{c.unresolved}</p>}
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  {!c.unresolved && <button className="btn-primary" disabled={saving !== null} onClick={() => confirm(c)}>{saving === c.epid ? "Saving…" : "Use this ePID"}</button>}
                  {c.url && <a className="tap text-brand-700 underline" href={c.url} target="_blank" rel="noreferrer">View ↗</a>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
