"use client";

// S12: look up eBay catalog candidates for one card, show each with its title and aspects, and save the
// one the owner picks (any candidate, judged from its listing). Nothing is ever assigned without the click on "Use this ePID".

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { confirmCandidate } from "@/lib/ebayConfirm";
import { CandidateRow } from "@/lib/ebayCandidateRow";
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
    const r = await confirmCandidate(supabase, cardId, alsoIds, c);
    setSaving(null);
    if (!r.ok) return setSaveError(r.message);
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
            {state.result.candidates.map((c) => <CandidateRow key={c.epid} c={c} saving={saving === c.epid} busy={saving !== null} onConfirm={confirm} />)}
          </ul>
        </div>
      )}
    </div>
  );
}
