"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { emptyRow, isBlank, parsePaste, type CacheRow, type EntryRow, type Summary } from "@/lib/entry";

type Review = { row: EntryRow; candidates: CacheRow[] };
type Result = {
  summary: Summary;
  review: Review[];
  unverified: { row: EntryRow; reason: string }[];
  checklistDates: Record<string, string | null>;
};

const COLS: { key: keyof EntryRow; label: string; placeholder: string }[] = [
  { key: "set", label: "Set", placeholder: "2026 Topps Flagship" },
  { key: "cardNo", label: "Card #", placeholder: "35" },
  { key: "hint", label: "Parallel / insert hint", placeholder: "gold (blank = base)" },
];
const REASON: Record<string, string> = {
  no_set: "set not in cache",
  no_card: "card number not on checklist",
  no_hint_match: "no variant matches the hint",
};

async function post(body: unknown) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch("/api/entry", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${data.session?.access_token ?? ""}` },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? "Failed.");
  return json;
}

export default function EntryPage() {
  const [rows, setRows] = useState<EntryRow[]>(() => Array.from({ length: 10 }, emptyRow));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [picks, setPicks] = useState<Record<number, string>>({});
  const [reviewDone, setReviewDone] = useState(0);
  const cells = useRef<Record<string, HTMLInputElement | null>>({});

  const focus = (r: number, c: number) => cells.current[`${r}:${c}`]?.focus();

  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>, r: number) => {
    const text = e.clipboardData.getData("text");
    if (!/[\n\t]/.test(text)) return; // a single value pastes normally
    const parsed = parsePaste(text);
    if (parsed.length === 0) return;
    e.preventDefault();
    setRows((cur) => {
      const next = cur.slice(0, r);
      next.push(...parsed);
      next.push(...cur.slice(r + parsed.length));
      while (next.length < 10) next.push(emptyRow());
      return next;
    });
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const down = e.shiftKey ? r - 1 : r + 1;
      if (down < 0) return;
      if (down >= rows.length) setRows((cur) => [...cur, emptyRow()]);
      setTimeout(() => focus(down, c), 0);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      focus(r + (e.key === "ArrowDown" ? 1 : -1), c);
    }
  };

  const edit = (r: number, key: keyof EntryRow, v: string) =>
    setRows((cur) => cur.map((row, i) => (i === r ? { ...row, [key]: v } : row)));

  const filled = rows.filter((r) => !isBlank(r));
  const missing = filled.filter((r) => !r.cardNo.trim()).length;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const out: Result = await post({ rows: filled });
      setResult(out);
      setPicks({});
      setReviewDone(0);
      setReviewOpen(false);
      setRows(Array.from({ length: 10 }, emptyRow));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed.");
    } finally {
      setBusy(false);
    }
  };

  const saveReview = async () => {
    if (!result) return;
    const choices = Object.entries(picks).map(([i, cacheId]) => ({ row: result.review[Number(i)].row, cacheId }));
    if (choices.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const out = await post({ choices });
      setReviewDone((n) => n + out.created);
      setResult({ ...result, review: result.review.filter((_, i) => !picks[i]) });
      setPicks({});
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed.");
    } finally {
      setBusy(false);
    }
  };

  const s = result?.summary;
  const created = (s?.created ?? 0) + reviewDone;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Quick entry</h1>
        <p className="text-sm text-zinc-500">
          Type set, card number and a word about the parallel, row after row. Enter moves down, Tab moves right. Paste rows from your sheet into any cell.
        </p>
      </div>

      <div className="rounded-lg border border-zinc-200 bg-white text-sm">
        <div className="hidden grid-cols-[2rem_repeat(3,minmax(0,1fr))] bg-zinc-50 text-left text-xs text-zinc-500 sm:grid">
          <span className="px-2 py-1.5">#</span>
          {COLS.map((c) => <span key={c.key} className="px-2 py-1.5 font-medium">{c.label}</span>)}
        </div>
        {rows.map((row, r) => (
          <div key={r} className="grid grid-cols-1 border-t border-zinc-100 first:border-t-0 sm:grid-cols-[2rem_repeat(3,minmax(0,1fr))] sm:first:border-t">
            <span className="px-2 pt-2 text-xs text-zinc-500 sm:py-0 sm:pt-0 sm:leading-8">{r + 1}</span>
            {COLS.map((col, c) => (
              <label key={col.key} className="block">
                <span className="px-2 text-xs text-zinc-500 sm:hidden">{col.label}</span>
                <input
                  ref={(el) => { cells.current[`${r}:${c}`] = el; }}
                  value={row[col.key]}
                  placeholder={r === 0 ? col.placeholder : ""}
                  aria-label={`${col.label}, row ${r + 1}`}
                  onChange={(e) => edit(r, col.key, e.target.value)}
                  onPaste={(e) => onPaste(e, r)}
                  onKeyDown={(e) => onKey(e, r, c)}
                  className="min-h-11 w-full bg-transparent px-2 py-1.5 text-base outline-none focus:bg-sky-50 pointer-fine:min-h-0 pointer-fine:text-sm"
                />
              </label>
            ))}
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button onClick={submit} disabled={busy || filled.length === 0 || missing > 0}
          className="min-h-10 rounded-md bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-40 max-sm:w-full pointer-fine:min-h-0">
          {busy ? "Working…" : `Add ${filled.length} row${filled.length === 1 ? "" : "s"}`}
        </button>
        <button onClick={() => setRows((cur) => [...cur, ...Array.from({ length: 10 }, emptyRow)])} className="tap text-sm text-zinc-500 hover:text-zinc-900">
          + 10 rows
        </button>
        {missing > 0 && <span className="text-sm text-amber-700">{missing} row{missing === 1 ? " needs" : "s need"} a card number.</span>}
      </div>

      {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}

      {result && s && (
        <div className="space-y-2 rounded-lg border border-zinc-200 bg-white p-4 text-sm">
          <div className="font-medium">
            {created} cards created · {s.matched + reviewDone} matched to the platform ·{" "}
            {result.review.length > 0 ? (
              <button className="tap underline" onClick={() => setReviewOpen((o) => !o)}>{result.review.length} in review</button>
            ) : "0 in review"}{" "}
            · {s.unverified} unverified · <Link href="/" className="text-sky-700 underline">see inventory</Link>
          </div>
          {Object.keys(result.checklistDates).length > 0 && (
            <div className="text-xs text-zinc-500">
              Checklist versions: {Object.entries(result.checklistDates).map(([k, v]) => `${k} (${v ?? "undated"})`).join(", ")}
            </div>
          )}
          {s.unverified > 0 && (
            <details className="text-xs text-zinc-600">
              <summary className="tap cursor-pointer">Unverified (created as free text)</summary>
              <ul className="mt-1 list-disc pl-5">
                {result.unverified.map((u, i) => (
                  <li key={i}>{u.row.set} #{u.row.cardNo} {u.row.hint} — {REASON[u.reason] ?? u.reason}</li>
                ))}
              </ul>
            </details>
          )}
          {reviewOpen && result.review.length > 0 && (
            <div className="space-y-2 border-t border-zinc-100 pt-2">
              <div className="text-xs text-zinc-500">The hint matched several variants. Pick one per row; these cards are not created until you save.</div>
              {result.review.map((rv, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <span className="w-full truncate sm:w-64">{rv.row.set} #{rv.row.cardNo} “{rv.row.hint}”</span>
                  <select value={picks[i] ?? ""} onChange={(e) => setPicks((p) => ({ ...p, [i]: e.target.value }))}
                    className="input w-full sm:w-auto">
                    <option value="">— choose —</option>
                    {rv.candidates.map((c) => (
                      <option key={c.id} value={c.id}>{c.player_names} · {c.parallel || "Base"}{c.serial_to ? ` /${c.serial_to}` : ""}</option>
                    ))}
                  </select>
                </div>
              ))}
              <button onClick={saveReview} disabled={busy || Object.keys(picks).length === 0}
                className="min-h-10 rounded-md bg-zinc-900 px-3 py-1.5 text-white disabled:opacity-40 max-sm:w-full pointer-fine:min-h-0">Save picks</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
