"use client";

// Photo scan (S15): drop, paste or pick card photos; each is downscaled in the browser, scanned, and shown as an
// editable form next to its checklist match. Nothing is saved until Dennis confirms a card. Review-before-save
// UX pattern borrowed from neonbinder/neonbinder-app (MIT, github.com/neonbinder/neonbinder-app),
// credited per the license note in docs/STORIES.md.

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { setKey, type CacheRow, type Resolution } from "@/lib/entry";
import type { CardCandidate } from "@/lib/cardScan";
import type { SheetScanResult } from "@/lib/scanHandler";
import { canConfirm, lookupKeys, resolveForm, setVariants, unverifiedCard, type ReviewForm } from "@/lib/scanReview";

const MAX_EDGE = 1600;
const MAX_B64 = 4 * 1024 * 1024; // stay under the 5 MB provider cap and Vercel's body limit

type Item = {
  id: number;
  name: string;
  /** the card's index within its sheet photo (1-based); pairs fronts with backs */
  index?: number;
  preview: string;
  /** the paired back photo, set when a backs scan merged into this row */
  preview2?: string;
  state: "scanning" | "ready" | "error" | "saved";
  error?: string;
  model?: string;
  confidence?: number | null;
  form: ReviewForm;
  /** the reader's original candidate, kept so a confirmed save can report the correction */
  candidate?: CardCandidate;
  reviewed: boolean;
  pick?: string; // cache id chosen among several variants
};

const blank: ReviewForm = { year: "", brand: "", set_name: "", subset: "", player_names: "", card_number: "", parallel: "", serial_to: "", serial_number: "", color: "", insert_name: "", team: "", jersey_number: "", is_rookie: false, is_auto: false, is_patch: false };
const formFrom = (c: CardCandidate): ReviewForm => ({
  year: c.year ? String(c.year) : "", brand: c.brand ?? "", set_name: c.set_name ?? "", subset: c.subset ?? "", player_names: c.player_names ?? "",
  card_number: c.card_number ?? "", parallel: c.parallel ?? "",
  color: c.color ?? "", insert_name: c.insert_name ?? "",
  team: c.team ?? "", jersey_number: c.jersey_number ?? "",
  serial_to: c.serial_to != null ? String(c.serial_to) : "", serial_number: c.serial_number != null ? String(c.serial_number) : "",
  is_rookie: !!c.is_rookie, is_auto: !!c.is_auto, is_patch: !!c.is_patch,
});

/** The backs fill the fronts' EMPTY fields only - never overwrite what the front read. */
/** True when the owner's final form says something the reader's candidate did not. */
function correctionDiffers(o: CardCandidate, c: Record<string, unknown>): boolean {
  const s = (v: unknown) => (v == null ? "" : String(v));
  return s(o.year) !== s(c.year) || (o.brand ?? "") !== c.brand || (o.set_name ?? "") !== c.set_name
    || (o.subset ?? "") !== c.subset || (o.player_names ?? "") !== c.player_names
    || (o.card_number ?? "") !== c.card_number || (o.parallel ?? "") !== c.parallel
    || (o.color ?? "") !== c.color || (o.insert_name ?? "") !== c.insert_name
    || (o.team ?? "") !== c.team || (o.jersey_number ?? "") !== c.jersey_number
    || s(o.serial_to) !== s(c.serial_to) || s(o.serial_number) !== s(c.serial_number)
    || !!o.is_rookie !== !!c.is_rookie || !!o.is_auto !== !!c.is_auto || !!o.is_patch !== !!c.is_patch;
}

function fillEmptyFields(front: ReviewForm, back: ReviewForm): ReviewForm {
  return {
    year: front.year || back.year,
    brand: front.brand || back.brand,
    set_name: front.set_name || back.set_name,
    subset: front.subset || back.subset,
    player_names: front.player_names || back.player_names,
    card_number: front.card_number || back.card_number,
    parallel: front.parallel || back.parallel,
    color: front.color || back.color,
    insert_name: front.insert_name || back.insert_name,
    team: front.team || back.team,
    jersey_number: front.jersey_number || back.jersey_number,
    serial_to: front.serial_to || back.serial_to,
    serial_number: front.serial_number || back.serial_number,
    is_rookie: front.is_rookie || back.is_rookie,
    is_auto: front.is_auto || back.is_auto,
    is_patch: front.is_patch || back.is_patch,
  };
}

/** Cuts card i (1-based, reading order = row-major) out of an n-card sheet photo.
 * The model reads row by row, so a simple grid matches the indices. */
async function cropCard(file: File, i: number, n: number): Promise<string> {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return "";
  const cols = n > 1 ? 2 : 1;
  const rows = Math.ceil(n / cols);
  const row = Math.floor((i - 1) / cols), col = (i - 1) % cols;
  const w = Math.floor(bmp.width / cols), h = Math.floor(bmp.height / rows);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  canvas.getContext("2d")!.drawImage(bmp, col * w, row * h, w, h, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", 0.8);
}

async function token() {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? "";
}

/** Downscales to MAX_EDGE and re-encodes as JPEG, lowering quality until the base64 fits. */
async function shrink(file: File): Promise<{ b64: string; preview: string }> {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) throw new Error("That file is not an image the browser can read.");
  const k = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * k);
  canvas.height = Math.round(bmp.height * k);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  for (const q of [0.85, 0.7, 0.55, 0.4]) {
    const url = canvas.toDataURL("image/jpeg", q);
    const b64 = url.split(",")[1];
    if (b64.length <= MAX_B64) return { b64, preview: url };
  }
  throw new Error("Could not shrink that photo under 5 MB.");
}

async function scan(b64: string, hint: string) {
  const res = await fetch("/api/scan", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
    body: JSON.stringify({ image_b64: b64, media_type: "image/jpeg", hint }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "Scan failed.");
  return json as { candidate: CardCandidate; model: string; provider: string };
}

class Unavailable extends Error {}

/** Sheet mode: the shrunk photo goes up (the original can exceed Vercel's body cap); the server splits or falls back to the harness whole-photo read. */
async function scanSheet(shrunk: { b64: string }, hint: string): Promise<SheetScanResult> {
  const res = await fetch("/api/scan", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
    body: JSON.stringify({ image_b64: shrunk.b64, media_type: "image/jpeg", sheet: true, hint }),
  });
  const json = await res.json().catch(() => ({}));
  if (json.unavailable) throw new Unavailable(json.error);
  if (!res.ok) throw new Error(json.error ?? "Scan failed.");
  return json as SheetScanResult;
}

/** The number lives on the back and phone fronts rarely show it: when the set and
 * the player point at exactly one checklist card, the number is a lookup, not a guess. */
async function guessNumber(f: ReviewForm): Promise<string | null> {
  if (f.card_number.trim() || !f.player_names.trim()) return null;
  const setKeys = setVariants(f).map(setKey).filter(Boolean);
  if (!setKeys.length) return null;
  const name = f.player_names.split(" / ")[0].trim();
  const { data } = await supabase.from("checklist_cache").select("card_no")
    .in("set_key", setKeys).ilike("player_names", `%${name}%`).limit(20);
  // one DISTINCT number across all his parallels: a lookup, not a guess.
  // two or more numbers (base + parallel rows) stay untouched.
  const nos = [...new Set((data ?? []).map((r) => (r as { card_no: string }).card_no))];
  return nos.length === 1 ? nos[0] : null;
}

async function loadCache(f: ReviewForm): Promise<CacheRow[]> {
  const { setKeys, cardKeys } = lookupKeys(f);
  if (!setKeys.length || !cardKeys.length) return [];
  const { data } = await supabase.from("checklist_cache").select("*").in("set_key", setKeys).in("card_key", cardKeys).order("id").limit(200);
  return (data ?? []) as unknown as CacheRow[];
}

const FIELDS: { key: keyof ReviewForm; label: string }[] = [
  { key: "year", label: "Year" }, { key: "brand", label: "Brand" }, { key: "set_name", label: "Set" }, { key: "subset", label: "Subset" },
  { key: "player_names", label: "Player" }, { key: "card_number", label: "Card #" }, { key: "parallel", label: "Parallel" },
  { key: "color", label: "Color" }, { key: "serial_number", label: "Copy #" }, { key: "serial_to", label: "Numbered /N" },
  { key: "team", label: "Team" }, { key: "jersey_number", label: "Jersey #" },
];
const FLAGS: { key: "is_rookie" | "is_auto" | "is_patch"; label: string }[] = [
  { key: "is_rookie", label: "Rookie" }, { key: "is_auto", label: "Auto" }, { key: "is_patch", label: "Patch" },
];

function Row({ item, onChange, onConfirm, onResolve }: { item: Item; onChange: (p: Partial<Item>) => void; onConfirm: (res: Resolution | null) => void; onResolve: (res: Resolution) => void }) {
  const [res, setRes] = useState<Resolution | null>(null);
  const f = item.form;
  // every field: a merge that touches only team/color must still re-resolve,
  // or the row keeps a stale checklist match the bulk confirm cannot see
  const sig = [f.year, f.brand, f.set_name, f.subset, f.player_names, f.card_number, f.parallel,
               f.color, f.insert_name, f.team, f.jersey_number, f.serial_to, f.serial_number].join("|");

  // Re-check the checklist whenever an identifying field changes (debounced).
  useEffect(() => {
    if (item.state !== "ready") return;
    setRes(null); // the previous lookup answers the OLD fields - it is void now
    let live = true;
    const t = setTimeout(async () => {
      let form = f;
      const guessed = await guessNumber(f);
      if (guessed) {
        form = { ...f, card_number: guessed };
        onChange({ form });
      }
      const r = resolveForm(form, await loadCache(form));
      if (live) { setRes(r); onResolve(r); }
    }, 400);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, item.state]);

  const set = (p: Partial<ReviewForm>) => onChange({ form: { ...f, ...p }, reviewed: false, pick: undefined });
  const needPick = res?.kind === "review" && !item.pick;
  const ok = item.state === "ready" && canConfirm(f) && !needPick && res !== null;

  return (
    <div className={`card p-3 ${item.state === "saved" ? "opacity-60" : ""}`}>
      <div className="flex gap-3">
        <div className="flex gap-1">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={item.preview} alt={`${item.name} front`} className="h-40 w-28 rounded object-contain bg-zinc-100" />
          {item.preview2 && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img src={item.preview2} alt={`${item.name} back`} className="h-40 w-28 rounded object-contain bg-zinc-100" />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span className="truncate">{item.name}</span>
            {item.model && <span>{item.model}{item.confidence != null && ` · ${Math.round(item.confidence * 100)}% sure`}</span>}
          </div>
          {item.state === "scanning" && <p className="text-sm text-zinc-500">Reading the card…</p>}
          {item.state === "error" && <p className="rounded bg-red-50 px-2 py-1 text-sm text-red-800">{item.error}</p>}
          {item.state === "saved" && <p className="text-sm text-emerald-700">Saved.</p>}
          {item.state === "ready" && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {FIELDS.map((c) => (
                  <label key={c.key} className="text-xs text-zinc-500">{c.label}
                    <input value={f[c.key] as string} onChange={(e) => set({ [c.key]: e.target.value })}
                      className="mt-0.5 w-full rounded border border-zinc-300 px-2 py-1 text-sm text-zinc-900" />
                  </label>
                ))}
                <div className="flex items-end gap-3 pb-1 text-sm">
                  {FLAGS.map((c) => (
                    <label key={c.key} className="flex items-center gap-1"><input type="checkbox" checked={f[c.key]} onChange={(e) => set({ [c.key]: e.target.checked })} />{c.label}</label>
                  ))}
                </div>
              </div>
              <div className="text-sm">
                {res === null && <span className="text-zinc-500">Checking the checklist…</span>}
                {res?.kind === "matched" && (
                  <span className="text-emerald-700">Checklist match: {res.match.set_label} #{res.match.card_no} {res.match.player_names}{res.match.parallel ? ` · ${res.match.parallel}` : ""}</span>
                )}
                {res?.kind === "review" && (
                  <div className="space-y-1">
                    <span className="text-amber-700">{res.note ?? "Several variants fit. Pick one:"}</span>
                    {res.candidates.map((c) => (
                      <label key={c.id} className="flex items-center gap-2">
                        <input type="radio" name={`pick-${item.id}`} checked={item.pick === c.id} onChange={() => onChange({ pick: c.id })} />
                        {c.set_label} #{c.card_no} {c.player_names} · {c.parallel || "base"}{c.serial_to ? ` /${c.serial_to}` : ""}
                      </label>
                    ))}
                  </div>
                )}
                {res?.kind === "unverified" && <span className="text-amber-700">Not on the checklist: it will be saved as free text, flagged unverified.</span>}
              </div>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={item.reviewed} disabled={!ok} onChange={(e) => onChange({ reviewed: e.target.checked })} />Looks right</label>
                <button disabled={!ok} onClick={() => onConfirm(res)} className="btn-primary disabled:opacity-40">Confirm and save</button>
                {!canConfirm(f) && <span className="text-xs text-amber-700">Needs a player and a card number.</span>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ScanPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [hint, setHint] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const next = useRef(1);
  const resolutions = useRef<Record<number, Resolution | null>>({});
  // the dropped files by name: the per-card crops are cut after the whole drop is scanned
  const fileRef = useRef<Map<string, File>>(new Map());

  const patch = useCallback((id: number, p: Partial<Item>) => setItems((cur) => cur.map((i) => (i.id === id ? { ...i, ...p } : i))), []);

  const add = useCallback(async (files: File[]) => {
    try {
    // The pile workflow (owner flow): he drops a bunch of photos and the engine
    // figures out what's what. Every sheet photo is scanned, classified by the
    // cards' own side field, then fronts-groups are paired with backs-groups by
    // player-name overlap and merged with orientation voting. Leftovers become
    // normal review rows.
    setMsg(null); // a stale message from the last drop must not describe this one
    const sheetResults: { id: number; name: string; preview: string; r: SheetScanResult }[] = [];
    const rowsFromCard = (c: SheetScanResult["cards"][number], name: string, preview: string, file?: File, n?: number): Item => ({
      id: next.current++,
      index: c.index,
      name: `Card ${c.index} · ${name}`,
      preview: c.image_b64 ? `data:${c.media_type};base64,${c.image_b64}` : preview,
      reviewed: false,
      ...("result" in c
        ? { state: "ready" as const, form: formFrom(c.result.candidate), candidate: c.result.candidate, model: `${c.result.provider} · ${c.result.model}`, confidence: c.result.candidate.confidence }
        : { state: "error" as const, form: blank, error: c.error }),
    });
    const promoteRows = (res: { id: number; r: SheetScanResult }) => {
      setItems((cur) => cur.map((i) => {
        if (i.id !== res.id || !("cards" in res.r)) return i;
        return res.r.cards.map((c) => rowsFromCard(c, i.name, i.preview));
      }).flat());
    };
    const images = files.filter((f) => f.type.startsWith("image/"));
    let done = 0;
    setMsg(`Scanning ${images.length} photo(s)...`);
    const scanOne = async (file: File) => {
      const id = next.current++;
      const name = file.name || "pasted photo";
      fileRef.current.set(name, file);
      setItems((cur) => [...cur, { id, name, preview: "", state: "scanning", form: blank, reviewed: false }]);
      try {
        const { b64, preview } = await shrink(file);
        patch(id, { preview });
        {
          const r = await scanSheet({ b64 }, hint);
          // the pile workflow: every sheet photo is scanned, classified by the
          // cards' own side field, and grouped after the whole drop is read
          sheetResults.push({ id, name, preview, r });
        }
      } catch (e) {
        patch(id, { state: "error", error: e instanceof Error ? e.message : "Scan failed." });
      } finally {
        done++;
        if (done % 5 === 0 || done === images.length) setMsg(`Scanning... ${done}/${images.length} photos done.`);
      }
    };
    // three photos at a time: the harness reads each sheet's cards in parallel,
    // so this keeps every seat busy without stampeding it
    const queue = [...images];
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      for (;;) {
        const file = queue.shift();
        if (!file) return;
        await scanOne(file);
      }
    });
    await Promise.all(workers);
    // The pile workflow, stage 2: classify each sheet scan by its cards' side
    // field, pair fronts-groups with backs-groups by player-name overlap, and
    // merge the best pairs with orientation voting. Leftovers stay as rows.
    // Stage 2: build the rows (with the per-card crops), insert them, classify
    // each sheet by its cards' side field, pair fronts-groups with backs-groups
    // by player-name overlap, and merge with orientation voting.
    const fileOf = (res: { name: string }): File | undefined => fileRef.current.get(res.name);
    const nameOf = (f: ReviewForm) => f.player_names.toLowerCase().replace(/[^a-z ]/g, "").split(" / ")[0].trim();
    const bestMapIsIdentity = (m: (i: number) => number, n: number) => Array.from({ length: n }, (_, i) => m(i)).every((v, i) => v === i);
    const built = new Map<number, Item[]>();
    for (const res of sheetResults) {
      const cards: Item[] = await Promise.all(res.r.cards.map(async (c) => {
        const row = rowsFromCard(c, res.name, res.preview);
        if (!c.image_b64 && row.state === "ready") {
          const f = fileOf(res);
          row.preview = (f ? await cropCard(f, c.index ?? 1, res.r.cards.length) : "") || res.preview;
        }
        return row;
      }));
      // any photo can crop the same card twice: same player AND the same
      // printed number, serial, or set+colour means a double crop, not two cards
      const seen = new Set<string>();
      const deduped: typeof cards = [];
      for (const row of cards) {
        const f = row.form;
        const player = f.player_names.toLowerCase().trim();
        const num = f.card_number.trim(), ser = f.serial_to.trim();
        const setc = `${f.set_name.toLowerCase().trim()}|${f.color.toLowerCase().trim()}`;
        const key = player && (num || ser || f.set_name.trim() || f.color.trim())
          ? `${player}|${num}|${ser}|${setc}` : `${row.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push(row);
      }
      if (deduped.length < cards.length) {
        setMsg(`${cards.length - deduped.length} duplicate crop(s) were merged.`);
      }
      built.set(res.id, deduped);
      // the BUILT rows enter the list, replacing the placeholder: the merge
      // later matches these exact ids, so they must be the same objects
      setItems((cur) => cur.flatMap((i) => (i.id === res.id ? built.get(res.id)! : [i])));
    }
    const rowNameSets = new Map<number, string[]>();
    for (const res of sheetResults) rowNameSets.set(res.id, (built.get(res.id) ?? []).map((c) => (c.state === "ready" ? nameOf(c.form) : "")));
    // The model's side field is one vote, not the rule: what makes two sheets a
    // pair is that their player names overlap. Pair every unpaired group with
    // its best-overlap partner; the merge fills only empty fields, so pairing
    // two genuine fronts sheets of the same cards would be a no-op anyway.
    const paired = new Set<number>();
    const order = sheetResults.map((_, i) => i);
    for (const fi of order) {
      if (paired.has(fi)) continue;
      const fres = sheetResults[fi];
      const fcards = built.get(fres.id) ?? [];
      let best = -1, bestOverlap = 0, bestMap: ((i: number) => number) | null = null;
      for (const bi of order) {
        if (bi === fi || paired.has(bi)) continue;
        const bcards = built.get(sheetResults[bi].id) ?? [];
        const readyByIndex = new Map(bcards.filter((c) => c.state === "ready").map((c) => [c.index ?? 0, c]));
        // positions must align with the cards' own indexes: blanks stay in for
        // errored fronts, so position i is card index i+1 for the vote and the merge
        const fnames = fcards.map((c) => (c.state === "ready" ? nameOf(c.form) : ""));
        const bn = (i: number) => { const b = readyByIndex.get(i + 1); return b ? nameOf(b.form) : ""; };
        const rows = Math.ceil(fnames.length / 2);
        const mappings: ((i: number) => number)[] = [
          (i) => i,
          (i) => fnames.length - 1 - i,
          (i) => { const r = i % rows, c2 = Math.floor(i / rows); return r * 2 + (c2 ? 1 : 0); },
          (i) => { const r = i % rows, c2 = Math.floor(i / rows); return (rows - 1 - r) * 2 + (c2 ? 1 : 0); },
        ];
        const fReady = fcards.filter((c) => c.state === "ready").length;
        const bReady = bcards.filter((c) => c.state === "ready").length;
        for (const m of mappings) {
          const overlap = fnames.filter((n, i) => { const b = bn(m(i)); return n && b && (b.includes(n) || n.includes(b) || n.split(" ").some((w) => w.length > 3 && b.includes(w))); }).length;
          if (overlap > bestOverlap) { bestOverlap = overlap; best = bi; bestMap = m; }
        }
        // equal counts and opposite faces: position is the contract. The name
        // vote must BEAT identity by two to override it - front reads come at
        // half confidence and hallucinate, so a weak vote must not break a
        // positional pair.
        if (fReady === bReady && fReady > 0) {
          const identOverlap = fnames.filter((n, i) => { const b = bn(i); return n && b && (b.includes(n) || n.includes(b) || n.split(" ").some((w) => w.length > 3 && b.includes(w))); }).length;
          if (bestMap && best !== -1 && !(bestOverlap >= identOverlap + 2 && bestOverlap >= Math.ceil(fReady / 2))) {
            bestMap = (i) => i;
            best = bi;
            bestOverlap = identOverlap;
          }
        }
      }
      if (best >= 0 && bestMap && (bestOverlap >= Math.ceil(fcards.filter((c) => c.state === "ready").length / 2) || bestMapIsIdentity(bestMap, fcards.length))) {
        paired.add(fi); paired.add(best);
        const bres = sheetResults[best];
        const bcards = built.get(bres.id) ?? [];
        const backIds = new Set(bcards.map((c) => c.id));
        const readyByIndex = new Map(bcards.filter((c) => c.state === "ready").map((c) => [c.index ?? 0, c]));
        const rotate = bestMap !== ((i: number) => i);
        const fcardIds = new Set(fcards.map((c) => c.id));
        let mergedCount = 0;
        const mergedRows = fcards.map((f, at) => {
          const back = readyByIndex.get(bestMap!(at) + 1) as Item | undefined;
          if (!back) return f;
          mergedCount++;
          resolutions.current[f.id] = null;
          let form = fillEmptyFields(f.form, back.form);
          // the backs read at 85-98%, the fronts at 50-60% and hallucinate:
          // a weak front player name loses to a solid back player name
          const fConf = f.candidate?.confidence ?? 0;
          const bName = back.form.player_names.trim();
          if (fConf < 0.7 && bName && f.form.player_names.trim().toLowerCase() !== bName.toLowerCase()) {
            form = { ...form, player_names: bName };
          }
          return { ...f, form, preview2: back.preview, reviewed: false, pick: undefined };
        });
        // promoteRows already replaced both placeholders with the built rows:
        // remove every row of both groups and append the merged rows.
        setItems((cur) => {
          const kept = cur.filter((i) => !backIds.has(i.id) && !fcardIds.has(i.id));
          return [...kept, ...mergedRows];
        });
        setMsg((rotate ? "Merged the backs into 6 fronts - the photo was rotated, the order was corrected by the player names." : `Merged the backs into ${mergedCount} fronts.`) + (mergedCount < fcards.length ? ` (${fcards.length - mergedCount} row(s) had no readable back.)` : ""));
      } else {
        setMsg(sheetResults[fi].r.note ?? `Read ${fcards.filter((c) => c.state === "ready").length} card(s). The matching backs photo has not been dropped yet.`);
      }
    }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not process the drop.");
    }
  }, [hint, patch]);

  // The saved card's photos live on the harness (card-photos/<user>/<card>/) so
  // the eBay draft can reuse them. Best effort - a failed store never blocks the save.
  async function storePhotos(item: Item, cardId: string) {
    const sides: [string, string | undefined][] = [["front", item.preview], ["back", item.preview2]];
    for (const [side, dataUrl] of sides) {
      const b64 = dataUrl?.split(",")[1];
      if (!b64) continue;
      try {
        await fetch("/api/card-photos", {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
          body: JSON.stringify({ cardId, side, image_b64: b64 }),
        });
      } catch { /* best effort */ }
    }
  }

  // The owner's edit is the training signal: what the reader said vs what he kept.
  // Only real diffs are worth teaching - a back-filled number is context, not a
  // correction. Types are normalised so the example does not read as a type change.
  // Best effort - a failed report never blocks the save.
  async function reportCorrection(item: Item) {
    const original = item.candidate;
    if (!original) return;
    const f = item.form;
    const corrected = {
      year: f.year || null, brand: f.brand || null, set_name: f.set_name || null, subset: f.subset || null,
      player_names: f.player_names || null, card_number: f.card_number || null, parallel: f.parallel || null,
      color: f.color || null, insert_name: f.insert_name || null,
      team: f.team || null, jersey_number: f.jersey_number || null,
      serial_to: f.serial_to || null, serial_number: f.serial_number || null,
      is_rookie: f.is_rookie, is_auto: f.is_auto, is_patch: f.is_patch,
    };
    if (!correctionDiffers(original, corrected)) return; // noise trains nothing
    try {
      await fetch("/api/scan-feedback", {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ original, corrected, hint, context: item.name }),
      });
    } catch { /* best effort */ }
  }

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length) { e.preventDefault(); void add(files); }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [add]);

  // Saves one confirmed card. Verified cards go through the S17 add-card endpoint; free-text ones are inserted as unverified.
  async function save(item: Item, res: Resolution | null): Promise<string | null> {
    const f = item.form;
    if (res?.kind === "unverified" || res === null) {
      const { data, error } = await supabase.from("cards").insert(unverifiedCard(f)).select("id").single();
      if (error) throw new Error(error.message);
      return (data as { id: string }).id;
    }
    const cacheId = res.kind === "matched" ? res.match.id : item.pick;
    if (!cacheId) throw new Error("Pick a variant first.");
        const r = await fetch("/api/entry", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
      body: JSON.stringify({ choices: [{ row: res.row, cacheId, flags: {
        is_rookie: f.is_rookie, is_auto: f.is_auto, is_patch: f.is_patch,
        ...(f.serial_to.trim() ? { serial_to: Number(f.serial_to) } : {}),
        ...(f.serial_number.trim() ? { serial_number: Number(f.serial_number) } : {}),
        ...(f.color.trim() ? { color: f.color.trim() } : {}),
        ...(f.insert_name.trim() ? { insert_name: f.insert_name.trim() } : {}),
        ...(f.team.trim() ? { team: f.team.trim() } : {}),
        ...(f.jersey_number.trim() ? { jersey_number: f.jersey_number.trim() } : {}),
      } }] }),
    });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(json.error ?? "Could not save.");
    return (json.ids as string[] | undefined)?.[0] ?? null;
  }

  async function confirm(item: Item, res: Resolution | null): Promise<string | null> {
    let cardId: string | null = null;
    try {
      cardId = await save(item, res);
      patch(item.id, { state: "saved" });
      setMsg(null);
      if (cardId) {
        // the saved card owns its photos now: report the correction and file the crops
        void reportCorrection(item);
        void storePhotos(item, cardId);
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not save.");
      return null;
    }
    return cardId;
  }

  const reviewed = items.filter((i) => i.state === "ready" && i.reviewed);
  const savingRef = useRef(false);
  async function confirmAll() {
    if (savingRef.current) return; // a second click must not double-insert
    savingRef.current = true;
    try {
      let skipped = 0;
      for (const i of reviewed) {
        const res = resolutions.current[i.id];
        if (res) await confirm(i, res); // a card whose checklist check has not finished is left for its own button
        else skipped++;
      }
      if (skipped) setMsg(`${skipped} reviewed card(s) were still being checked against the checklist - confirm them separately.`);
    } finally {
      savingRef.current = false;
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Scan cards</h1>
        <p className="text-sm text-zinc-500">Drop, paste or pick photos. Each card is read, matched against your checklist, and shown for review. Nothing saves until you confirm it.</p>
      </div>
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void add([...e.dataTransfer.files]); }}
        className="flex flex-col items-center gap-2 rounded-lg border-2 border-dashed border-zinc-300 bg-white p-6 text-sm text-zinc-500"
      >
        <span>Drop photos here, or paste (Ctrl+V)</span>
        <input type="file" accept="image/*" multiple onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <input value={hint} onChange={(e) => setHint(e.target.value)} placeholder="Optional hint for the reader, e.g. 2026 Topps Chrome"
          className="w-full max-w-md rounded border border-zinc-300 px-2 py-1 text-zinc-900" />
      </div>
      {msg && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{msg}</div>}
      <div className="space-y-3">
        {items.map((i) => (
          <Row key={i.id} item={i} onChange={(p) => patch(i.id, p)} onConfirm={(r) => void confirm(i, r)} onResolve={(r) => { resolutions.current[i.id] = r; }} />
        ))}
      </div>
      {items.length > 0 && (
        <button disabled={reviewed.length === 0 || savingRef.current} onClick={confirmAll} className="btn-primary disabled:opacity-40">
          Confirm {reviewed.length} reviewed card{reviewed.length === 1 ? "" : "s"}
        </button>
      )}
    </div>
  );
}
