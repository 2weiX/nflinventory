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
import { rowByIndex, slimSheetForPair } from "@/lib/sheetPairing";
import { pairPile, type PileCard } from "@/lib/pilePairing";
import { mergeBackAuthority } from "@/lib/pairMerge";
import { planFinalCut, type CutSpec } from "@/lib/finalCut";
import { InFlight } from "@/lib/inFlight";
import { fallbackNote, FALLBACK_STATUSES, headerDpi, JOB_LABEL, JOB_MAX_B64, jobCutSpec, jobEligible, jobRows, jobPairWorkDpi, pollJob, saveJobRow, uprightRows, type JobCut, type JobStatus } from "@/lib/scanJob";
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
  /** the measured flags from locate_sheet/pair_sheets/read_pair, shown as text */
  flags?: string[];
  error?: string;
  model?: string;
  confidence?: number | null;
  form: ReviewForm;
  /** the reader's original candidate, kept so a confirmed save can report the correction */
  candidate?: CardCandidate;
  reviewed: boolean;
  pick?: string; // cache id chosen among several variants
  /** WP7: where this card sits on its sheet's work copy, so the final photo can be cut from the original file */
  cut?: CutSpec;
  /** the file this card was scanned from: keyed on the row, never on the name (scanner apps reuse
   * one file name for every photo - "ebay.jpeg" twelve times - and a name map then cuts every
   * card from the LAST file: wrong crop, wrong rotation, and only the truly-last card looks right) */
  file?: File;
  /** WP7: the FINAL front/back photos (data URLs) cut from the original file; what the photo store receives */
  finalFront?: string;
  finalBack?: string;
  /** S15 job flow: the harness job and this card's number in it; confirm collects the full-resolution photos from there */
  job?: { id: string; n: number; files: [File, File]; work: [{ w: number; h: number }, { w: number; h: number }]; frontCut?: JobCut; backCut?: JobCut };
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

/** WP3: the work copy. Flatbed scans keep FULL resolution (the geometry needs
 * it: 3000 px failed, full-res q75 passed at max 3 MB). Quality steps down
 * first, then the long edge in 200 px steps, and work_dpi follows the scale. */
async function shrink(file: File, scanDpi: number, maxB64 = MAX_B64, startK = 1): Promise<{ b64: string; preview: string; workDpi: number; k: number; w: number; h: number }> {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) throw new Error("That file is not an image the browser can read.");
  const canvas = document.createElement("canvas");
  const draw = (k: number) => {
    canvas.width = Math.round(bmp.width * k);
    canvas.height = Math.round(bmp.height * k);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  };
  // startK < 1: begin at that resize factor (the job flow gives both sheets of a pair the SAME factor)
  let k = Math.min(1, Math.max(0.2, startK));
  for (const q of [0.85, 0.8, 0.75, 0.7]) {
    draw(k);
    const url = canvas.toDataURL("image/jpeg", q);
    const b64 = url.split(",")[1];
    if (b64.length <= maxB64) return { b64, preview: url, workDpi: Math.round(scanDpi * k), k, w: canvas.width, h: canvas.height };
  }
  while (k > 0.2) {
    k = Math.max(0.2, k - 200 / Math.max(bmp.width, bmp.height));
    draw(k);
    for (const q of [0.7, 0.55]) {
      const url = canvas.toDataURL("image/jpeg", q);
      const b64 = url.split(",")[1];
      if (b64.length <= maxB64) return { b64, preview: url, workDpi: Math.round(scanDpi * k), k, w: canvas.width, h: canvas.height };
    }
  }
  throw new Error("Could not shrink that photo under 5 MB.");
}

/** WP5: turn a crop by turns_ccw quarter-turns (the geometry's measured answer). */
async function rotateDataUrl(dataUrl: string, turnsCcw: number): Promise<string> {
  const t = ((turnsCcw % 4) + 4) % 4;
  if (!t) return dataUrl;
  const img = new Image();
  img.src = dataUrl;
  await img.decode().catch(() => Promise.reject(new Error("a crop could not be decoded")));
  const canvas = document.createElement("canvas");
  const swap = t % 2 === 1;
  canvas.width = swap ? img.naturalHeight : img.naturalWidth;
  canvas.height = swap ? img.naturalWidth : img.naturalHeight;
  const ctx = canvas.getContext("2d")!;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(-t * Math.PI / 2);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  return canvas.toDataURL("image/jpeg", 0.9);
}

/** WP7: cuts one card's final photo from the ORIGINAL dropped file: the work-copy box is scaled to
 * the original, the card is rotated upright by the measured angle, then turned by turns_ccw
 * quarter-turns (ccw = negative canvas angle) - one resample. Returns null when it cannot be done
 * honestly (the caller then keeps the harness crop and flags it): never an invented crop. */
async function cutFinal(file: File | undefined, spec: CutSpec | undefined, turnsCcw: number): Promise<{ url: string | null; flag?: string }> {
  if (!file || !spec) return { url: null, flag: "final_photo_unavailable: original file not kept" };
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return { url: null, flag: "final_photo_unavailable: original could not be decoded" };
  try {
    const r = planFinalCut(spec, bmp.width, bmp.height, turnsCcw);
    if (!r.ok) return { url: null, flag: r.flag };
    const { plan } = r;
    const canvas = document.createElement("canvas");
    canvas.width = plan.outW; canvas.height = plan.outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { url: null, flag: "final_photo_unavailable: no canvas" };
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(plan.outW / 2, plan.outH / 2);
    ctx.rotate(plan.theta);
    ctx.translate(-plan.srcCx, -plan.srcCy);
    ctx.drawImage(bmp, 0, 0);
    return { url: canvas.toDataURL("image/jpeg", 0.92) };
  } finally {
    bmp.close();
  }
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

/** S15 job flow: one fast call to the harness job tools through /api/scan (the job holds the long work). */
async function jobCall<T>(job: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/scan", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
    body: JSON.stringify({ job }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `The measured engine failed (HTTP ${res.status}).`);
  return json as T;
}

/** The pixel size and header DPI of a dropped file; null when the browser cannot read it. */
async function sheetFacts(file: File): Promise<{ width: number; height: number; dpi: number | null } | null> {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return null;
  const facts = { width: bmp.width, height: bmp.height, dpi: headerDpi(new Uint8Array(await file.slice(0, 262144).arrayBuffer())) };
  bmp.close();
  return facts;
}

/** Sheet mode: the shrunk photo goes up (the original can exceed Vercel's body cap); the server splits or falls back to the harness whole-photo read. */
async function scanSheet(shrunk: { b64: string }, hint: string, workDpi?: number): Promise<SheetScanResult> {
  const res = await fetch("/api/scan", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
    body: JSON.stringify({ image_b64: shrunk.b64, media_type: "image/jpeg", sheet: true, hint, work_dpi: workDpi }),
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

function Row({ item, saving, onChange, onConfirm, onResolve }: { item: Item; saving: boolean; onChange: (p: Partial<Item>) => void; onConfirm: (res: Resolution | null) => void; onResolve: (res: Resolution) => void }) {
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
  const ok = item.state === "ready" && canConfirm(f) && !needPick && res !== null && !saving;

  return (
    <div className={`card p-3 ${item.state === "saved" ? "opacity-60" : ""}`}>
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="flex gap-1">
          {([["front", item.preview, "finalFront"], ["back", item.preview2, "finalBack"]] as const)
            .filter(([, src]) => !!src)
            .map(([side, src, finalKey]) => (
              <div key={side} className="flex flex-col items-center gap-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src!} alt={`${item.name} ${side}`} className="h-40 w-1/2 max-w-28 rounded object-contain bg-zinc-100 sm:w-28" />
                {item.state === "ready" && (
                  <button type="button" title={`Rotate the ${side} 90 counterclockwise - what you see is what gets saved`}
                    className="tap justify-center px-2 text-xs text-zinc-500 hover:text-zinc-900"
                    onClick={async () => {
                      const rotated = await rotateDataUrl(src!, 1);
                      onChange({ [finalKey]: rotated, preview: side === "front" ? rotated : item.preview, preview2: side === "back" ? rotated : item.preview2 } as Partial<Item>);
                    }}>
                    ⟲ 90°
                  </button>
                )}
              </div>
            ))}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-zinc-500">
            <span className="min-w-0 truncate">{item.name}</span>
            {item.model && <span>{item.model}{item.confidence != null && ` · ${Math.round(item.confidence * 100)}% sure`}</span>}
          </div>
          {item.state === "scanning" && <p role="status" className="animate-pulse text-sm text-zinc-500">Reading the card…</p>}
          {item.state === "error" && <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{item.error}</p>}
          {item.state === "saved" && <p role="status" className="text-sm font-medium text-emerald-700">✓ Saved.</p>}
          {item.state === "ready" && (
            <>
              <div className="grid gap-2 sm:grid-cols-4">
                {FIELDS.map((c) => (
                  <label key={c.key} className="text-xs text-zinc-500">{c.label}
                    <input value={f[c.key] as string} onChange={(e) => set({ [c.key]: e.target.value })}
                      className="input mt-0.5" />
                  </label>
                ))}
                <div className="flex flex-wrap items-end gap-x-4 text-sm sm:pb-1">
                  {FLAGS.map((c) => (
                    <label key={c.key} className="tick"><input type="checkbox" checked={f[c.key]} onChange={(e) => set({ [c.key]: e.target.checked })} />{c.label}</label>
                  ))}
                </div>
              </div>
              <div className="text-sm">
                {res === null && <span className="text-zinc-500">Checking the checklist…</span>}
                {res?.kind === "matched" && (
                  <span className="font-medium text-emerald-700">Checklist match: {res.match.set_label} #{res.match.card_no} {res.match.player_names}{res.match.parallel ? ` · ${res.match.parallel}` : ""}</span>
                )}
                {res?.kind === "review" && (
                  <div className="space-y-1">
                    <span className="font-medium text-amber-700">{res.note ?? "Several variants fit. Pick one:"}</span>
                    {res.candidates.map((c) => (
                      <label key={c.id} className="tick items-start py-1">
                        <input type="radio" name={`pick-${item.id}`} checked={item.pick === c.id} onChange={() => onChange({ pick: c.id })} />
                        {c.set_label} #{c.card_no} {c.player_names} · {c.parallel || "base"}{c.serial_to ? ` /${c.serial_to}` : ""}
                      </label>
                    ))}
                  </div>
                )}
                {res?.kind === "unverified" && <span className="font-medium text-amber-700">Not on the checklist: it will be saved as free text, flagged unverified.</span>}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <label className="tick text-sm"><input type="checkbox" checked={item.reviewed} disabled={!ok} onChange={(e) => onChange({ reviewed: e.target.checked })} />Looks right</label>
                <button disabled={!ok} onClick={() => onConfirm(res)} className="btn-primary max-sm:w-full max-sm:justify-center">Confirm and save</button>
                {!canConfirm(f) && <span className="text-xs text-amber-700">Needs a player and a card number.</span>}
                {item.flags && item.flags.length > 0 && <span className="text-xs text-amber-700">Flags: {item.flags.join(", ")}</span>}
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
  // the file per scanned ROW id: immune to duplicate file names across a drop
  const rowFiles = useRef<Map<number, File>>(new Map());
  // WP3: the scanner's true DPI, a setting on this page (the browser cannot read it)
  const [scanDpi, setScanDpi] = useState(600);
  const scanDpiRef = useRef(600);
  useEffect(() => { scanDpiRef.current = scanDpi; }, [scanDpi]);

  // ids whose save is in flight: rendered from state so the row's buttons disable while it runs
  const [saving, setSaving] = useState<ReadonlySet<number>>(new Set());
  const savingIds = useRef(new InFlight<number>()); // the synchronous guard behind the state (a double click lands before a re-render)
  const [confirmingAll, setConfirmingAll] = useState(false);

  const patch = useCallback((id: number, p: Partial<Item>) => setItems((cur) => cur.map((i) => (i.id === id ? { ...i, ...p } : i))), []);

  /** S15 job flow: two sheet-like scanner files go to the harness job (the measured engine). Returns true when
   * the job produced the rows, a one-line reason when the existing per-file path must take over, or null when the
   * drop is not a scanner pair at all (no message). */
  const runJob = async (images: File[]): Promise<true | string | null> => {
    const facts = await Promise.all(images.map(sheetFacts));
    if (facts.some((x) => !x) || !jobEligible(facts as { width: number; height: number; dpi: number | null }[])) return null;
    const [fa, fb] = facts as { dpi: number | null }[];
    try {
      setMsg(`${JOB_LABEL}: preparing the two scans...`);
      // The scanner DPI of each file: its header, else the page field. The harness needs the DPI of the
      // work copies as a NUMBER (canvas output has none): without it the job cannot run (17 Dec 15:53 failure).
      const dpiA = fa.dpi ?? scanDpiRef.current, dpiB = fb.dpi ?? scanDpiRef.current;
      let [sa, sb] = await Promise.all(images.map((f, i) => shrink(f, i ? dpiB : dpiA, JOB_MAX_B64)));
      // each file shrinks until it fits, so the two factors differ: redo the larger copy at the smaller
      // factor, so that ONE work_dpi is true for both files
      for (let pass = 0; pass < 3 && Math.abs(sa.k - sb.k) >= 0.001; pass++) {
        const k = Math.min(sa.k, sb.k);
        if (sa.k > k) sa = await shrink(images[0], dpiA, JOB_MAX_B64, k);
        else sb = await shrink(images[1], dpiB, JOB_MAX_B64, k);
      }
      const workDpi = jobPairWorkDpi(dpiA, dpiB, sa.k, sb.k);
      if (!workDpi) throw new Error("the two scans do not have the same DPI - scan both sheets with the same scanner setting");
      const { job } = await jobCall<{ job: string }>({ action: "start", a_b64: sa.b64, b_b64: sb.b64, work_dpi: workDpi });
      setMsg(`${JOB_LABEL}: cutting the cards (about a minute)...`);
      const r = await pollJob(() => jobCall<JobStatus>({ action: "status", job }));
      if (FALLBACK_STATUSES.has(r.status)) return fallbackNote(r);
      // the previews are upright already; a side that still reports turns_ccw is turned here, client-side
      const rows = r.status === "ok" ? await uprightRows(jobRows(r), rotateDataUrl) : [];
      if (!rows.length) return fallbackNote(r);
      const label = `${images[0].name || "scan"} + ${images[1].name || "scan"}`;
      const base: Item[] = rows.map((row) => ({
        id: next.current++, name: `Card ${row.card} · ${label}`, preview: row.front, preview2: row.back, state: "scanning",
        form: blank, reviewed: false, flags: row.flags, job: { id: job, n: row.card, files: [images[0], images[1]], work: [{ w: sa.w, h: sa.h }, { w: sb.w, h: sb.h }], frontCut: row.frontCut, backCut: row.backCut }, model: "measured engine",
      }));
      setItems((cur) => [...cur, ...base]);
      setMsg(`${JOB_LABEL}: ${rows.length} card(s) found, reading them...`);
      const queue = base.slice();
      await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          try {
            const res = await fetch("/api/scan", {
              method: "POST",
              headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
              body: JSON.stringify({ read_pair: { front_b64: item.preview.split(",")[1], back_b64: item.preview2!.split(",")[1] } }),
            });
            const jr = await res.json().catch(() => ({}));
            if (!res.ok || !jr.candidate) throw new Error(jr.error ?? "the pair read failed");
            resolutions.current[item.id] = null;
            patch(item.id, { state: "ready", form: formFrom(jr.candidate), candidate: jr.candidate,
              model: `read_pair · ${jr.model ?? ""}`.trim(), confidence: jr.candidate.confidence,
              flags: [...(item.flags ?? []), ...(jr.flags ?? [])] });
          } catch (err) {
            patch(item.id, { state: "error", error: err instanceof Error ? err.message : "the pair read failed" });
          }
        }
      }));
      setMsg(`${JOB_LABEL}: ${rows.length} card(s).`);
      return true;
    } catch (e) {
      return `The measured path could not run (${e instanceof Error ? e.message : "failed"}) - scanning each file on its own instead.`;
    }
  };

  const add = useCallback(async (files: File[]) => {
    try {
    // The pile workflow (owner flow): he drops a bunch of photos and the engine
    // figures out what's what. Every sheet photo is scanned, classified by the
    // cards' own side field, then fronts-groups are paired with backs-groups by
    // player-name overlap and merged with orientation voting. Leftovers become
    // normal review rows.
    setMsg(null); // a stale message from the last drop must not describe this one
    const images = files.filter((f) => f.type.startsWith("image/"));
    let jobNote = "";
    if (images.length === 2) {
      const handled = await runJob(images);
      if (handled === true) return;
      if (handled) jobNote = `${handled} `;
    }
    const sheetResults: { id: number; order: number; name: string; preview: string; r: SheetScanResult; file: File }[] = [];
    const rowsFromCard = (c: SheetScanResult["cards"][number], name: string, preview: string, file?: File, n?: number): Item => ({
      id: next.current++,
      index: c.index,
      name: `Card ${c.index} · ${name}`,
      preview: c.image_b64 ? `data:${c.media_type ?? "image/jpeg"};base64,${c.image_b64}` : preview,
      reviewed: false,
      ...("result" in c
        ? { state: "ready" as const, form: formFrom(c.result.candidate), candidate: c.result.candidate, model: `${c.result.provider} · ${c.result.model}`, confidence: c.result.candidate.confidence }
        : "box" in (c as object)
          ? { state: "ready" as const, form: blank, model: "geometry", confidence: (c as { box?: { score?: number } }).box?.score }
          : { state: "error" as const, form: blank, error: "error" in c ? c.error : "the scan gave no readable answer" }),
    });
    let done = 0;
    setMsg(`${jobNote}Scanning ${images.length} photo(s)...`);
    const scanOne = async (file: File, order: number) => {
      const id = next.current++;
      const name = file.name || "pasted photo";
      rowFiles.current.set(id, file);
      setItems((cur) => [...cur, { id, name, file, preview: "", state: "scanning", form: blank, reviewed: false }]);
      try {
        const { b64, preview, workDpi } = await shrink(file, scanDpiRef.current);
        patch(id, { preview });
        {
          const r = await scanSheet({ b64 }, hint, workDpi);
          // Stand the photo upright before anything else: the reader reports the quarter-turns
          // (turns_ccw) per card, and one photo is shot in one orientation - the first card's turn
          // applies to the whole photo. Everything downstream (crops, previews, final photos,
          // storePhotos) then works on an upright image.
          const turn = (r.cards ?? []).reduce<number | null>((acc, c) => {
          const cand = "result" in c ? c.result.candidate : null;
          return acc ?? (cand?.turns_ccw ?? null);
        }, null) ?? 0;
          let upright = preview;
          if (turn) upright = await rotateDataUrl(preview, turn);
          patch(id, { preview: upright });
          sheetResults.push({ id, order, name, preview: upright, r, file });
        }
      } catch (e) {
        patch(id, { state: "error", error: e instanceof Error ? e.message : "Scan failed." });
      } finally {
        done++;
        if (done % 5 === 0 || done === images.length) setMsg(`${jobNote}Scanning... ${done}/${images.length} photos done.`);
      }
    };
    // three photos at a time: the harness reads each sheet's cards in parallel,
    // so this keeps every seat busy without stampeding it
    const queue = images.map((file, order) => ({ file, order }));
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      for (;;) {
        const job = queue.shift();
        if (!job) return;
        await scanOne(job.file, job.order);
      }
    });
    await Promise.all(workers);
    // The workers finish in completion order; pairing wants drop order (front sheet, its back sheet, next front...).
    sheetResults.sort((a, b) => a.order - b.order);
    // The pile workflow, stage 2: classify each sheet scan by its cards' side
    // field, pair fronts-groups with backs-groups by player-name overlap, and
    // merge the best pairs with orientation voting. Leftovers stay as rows.
    // Stage 2: build the rows (with the per-card crops), insert them, classify
    // each sheet by its cards' side field, pair fronts-groups with backs-groups
    // by player-name overlap, and merge with orientation voting.
    const geometryCard = (c: SheetScanResult["cards"][number]): c is Extract<SheetScanResult["cards"][number], { box: unknown }> => "box" in (c as object);
    const fileOf = (res: { file: File }): File => res.file;  // the sheet's OWN file: duplicate names (12 x ebay.jpeg) can no longer cross wires
    const built = new Map<number, Item[]>();
    for (const res of sheetResults) {
      const cards: Item[] = await Promise.all(res.r.cards.map(async (c) => {
        const row = rowsFromCard(c, res.name, res.preview, res.file);
        if (!c.image_b64 && row.state === "ready") {
          const f = fileOf(res);
          row.preview = (f ? await cropCard(f, c.index ?? 1, res.r.cards.length) : "") || res.preview;
        }
        if (geometryCard(c) && res.r.width && res.r.height) {
          const b = c.box;
          row.cut = { fileName: res.name, workW: res.r.width, workH: res.r.height, box: { cx: b.cx, cy: b.cy, w: b.w, h: b.h, angle: b.angle } };
        }
        return row;
      }));
      // double crops are dropped by the harness on image content (dHash) -
      // read-text dedupe here ate honest cards when weak front reads collided
      built.set(res.id, cards);
      // the BUILT rows enter the list, replacing the placeholder: the merge
      // later matches these exact ids, so they must be the same objects
      setItems((cur) => cur.flatMap((i) => (i.id === res.id ? built.get(res.id)! : [i])));
    }
    // Stage 2 (WP4): geometry replies pair through the harness pair_sheets -
    // positions, turns and flags come from measured code, not from reads.
    // The measured pairing needs resolution: below ~300 dpi the OCR words are too
    // noisy and the layout match mispairs (proven 5-of-6 wrong on ~100 dpi files).
    // Those drops go to the pile path, where the model reads carry the evidence.
    const geometryReply = (r: SheetScanResult): boolean =>
      Array.isArray(r.cards) && r.cards.length > 0 && "box" in (r.cards[0] as object) && (r.dpi ?? 0) >= 300;
    if (sheetResults.length === 1 && geometryReply(sheetResults[0].r)) {
      // one located sheet: the rows have measured boxes but no fields until a backs sheet pairs with it
      const n = sheetResults[0].r.cards.length;
      setMsg(`Located ${n} card(s) on ${sheetResults[0].name}. Drop the matching backs photo to read them.`);
      return;
    }
    if (sheetResults.length >= 2 && sheetResults.every((sr) => geometryReply(sr.r))) {
      const pairBody = async (sa: { r: SheetScanResult }, sb: { r: SheetScanResult }) => {
        // pair_sheets reads box/words/chars/ocr_deep + the sheet's dpi and shape,
        // and its reference contract says the inputs come WITHOUT image_b64.
        // The crop images are the bulk of a geometry reply: sending both sheets
        // whole was blowing past the ~4.5 MB request cap, the edge killed the
        // request with a bare non-JSON reply, and the client showed "Pairing
        // failed." while read_pair never ran (all rows stayed field-less).
        const res = await fetch("/api/scan", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
          body: JSON.stringify({ pair: { sheet_a: slimSheetForPair(sa.r), sheet_b: slimSheetForPair(sb.r) } }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error ?? `Pairing failed (HTTP ${res.status}).`);
        return json as { front: "a" | "b" | null; layout_relation?: string; text_matches?: number;
          pairs: { front_index: number; back_index: number;
          front_turns_ccw: number; back_turns_ccw: number; front_orientation_source: string; flags: string[] }[];
          unpaired_front: number[]; unpaired_back: number[]; note?: string };
      };
      let note = "";
      for (let x = 0; x + 1 < sheetResults.length; x += 2) {
        const A = sheetResults[x], B = sheetResults[x + 1];
        try {
          const pr = await pairBody(A, B);
          const frontSheet = pr.front === "b" ? B : A;
          const backSheet = pr.front === "b" ? A : B;
          const frontRows = built.get(frontSheet.id) ?? [];
          const backRows = built.get(backSheet.id) ?? [];
          // the harness numbers cards by its own index: look the rows up by it, never by array position
          const frontOf = (i: number) => rowByIndex(frontRows, i);
          const backOf = (i: number) => rowByIndex(backRows, i);
          const mergedRows: Item[] = [];
          const pairList = pr.pairs.slice();
          const readers = Array.from({ length: Math.min(3, pairList.length) }, async () => {
            for (;;) {
              const p = pairList.shift();
              if (!p) return;
              const f = frontOf(p.front_index), b = backOf(p.back_index);
              if (!f || !b) continue;
              try {
                // WP5: stand both crops upright per the measured turns
                const frontUp = await rotateDataUrl(f.preview, p.front_turns_ccw);
                const backUp = await rotateDataUrl(b.preview, p.back_turns_ccw);
                // WP7: the final photos come from the ORIGINAL file; a card that cannot be cut keeps the crop and says so
                const finF = await cutFinal(f.file, f.cut, p.front_turns_ccw);
                const finB = await cutFinal(b.file, b.cut, p.back_turns_ccw);
                const finalFlags = [finF.flag && `front ${finF.flag}`, finB.flag && `back ${finB.flag}`].filter(Boolean) as string[];
                const finals = { finalFront: finF.url ?? undefined, finalBack: finB.url ?? undefined };
                // WP6: the back is read first, the front with its fields as context
                const res = await fetch("/api/scan", {
                  method: "POST",
                  headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
                  body: JSON.stringify({ read_pair: { front_b64: frontUp.split(",")[1], back_b64: backUp.split(",")[1] } }),
                });
                const jr = await res.json().catch(() => ({}));
                if (!res.ok || !jr.candidate) throw new Error(jr.error ?? "the pair read failed");
                const form = formFrom(jr.candidate);
                resolutions.current[f.id] = null;
                const pairDiag = [
                  pr.layout_relation && `pair: relation ${pr.layout_relation}, text evidence ${pr.text_matches ?? 0}`,
                  ...p.flags.map((f2) => `pair flag: ${f2}`),
                  ...(pr.note ? [`pair note: ${pr.note}`] : []),
                ].filter(Boolean) as string[];
                mergedRows.push({ ...f, form, candidate: jr.candidate, model: `read_pair · ${jr.model ?? ""}`.trim(),
                  confidence: jr.candidate.confidence, preview: frontUp, preview2: backUp,
                  flags: [...pairDiag, ...p.flags, ...(jr.flags ?? []), ...finalFlags], reviewed: false, pick: undefined, ...finals });
              } catch (err) {
                mergedRows.push({ ...f, preview2: b.preview, reviewed: false, pick: undefined,
                  error: err instanceof Error ? err.message : "the pair read failed",
                  state: "error" as const, flags: p.flags, finalFront: undefined, finalBack: undefined });
              }
            }
          });
          await Promise.all(readers);
          {
            const missingFront = pr.unpaired_front.map((i) => frontOf(i)).filter(Boolean) as Item[];
            const missingBack = pr.unpaired_back.map((i) => backOf(i)).filter(Boolean) as Item[];
            // an unpaired card keeps its own row (not lost, not doubled) and gets its final photo, angle-straightened only
            const withFinal = async (row: Item, side: "finalFront" | "finalBack"): Promise<Item> => {
              const fin = await cutFinal(row.file, row.cut, 0);
              return { ...row, ...(fin.url ? { [side]: fin.url } : {}), ...(fin.flag ? { flags: [...(row.flags ?? []), fin.flag] } : {}) };
            };
            for (const row of missingFront) mergedRows.push(await withFinal(row, "finalFront"));
            for (const row of missingBack) mergedRows.push(await withFinal({ ...row, name: `${row.name} (back only)` }, "finalBack"));
          }
          const backIds = new Set(backRows.map((r) => r.id));
          const frontIds = new Set(frontRows.map((r) => r.id));
          setItems((cur) => {
            const kept = cur.filter((i) => !backIds.has(i.id) && !frontIds.has(i.id));
            return [...kept, ...mergedRows];
          });
          const flagText = pr.pairs.flatMap((p) => p.flags).filter((f) => f && !f.startsWith("front_orientation"));
          note = `Paired ${pr.pairs.length} card(s) by measured geometry` +
            (flagText.length ? ` - flags: ${[...new Set(flagText)].join(", ")}` : "") +
            (pr.unpaired_front.length || pr.unpaired_back.length ? ` (${pr.unpaired_front.length + pr.unpaired_back.length} card(s) unpaired)` : "");
        } catch (e) {
          note = e instanceof Error ? e.message : "Pairing failed.";
        }
      }
      if (sheetResults.length % 2 === 1) {
        const last = sheetResults[sheetResults.length - 1];
        note = `${note ? `${note}. ` : ""}${last.name} has no backs photo to pair with: drop the matching backs.`;
      }
      if (note) setMsg(note);
      return;
    }
    // Model replies (mode auto - phone photos): there are no measured boxes, so the pair_sheets
    // path above cannot run. The pile is paired the card-scan-splitter way (lib/pilePairing.ts):
    // photos pair by card layout (same / mirror_lr / mirror_tb), the image with more text is the back
    // (never file order; the side field only breaks a tie both photos agree on), and the relation is
    // the one whose matched cards share the most identifying words. A front with no evidence stays its own
    // row, flagged. The merge fills only empty fields and the front keeps the player.
    if (sheetResults.length >= 2) {
      const allRows = sheetResults.flatMap((sr) => (built.get(sr.id) ?? []).map((row) => ({ row, image: String(sr.id), slots: sr.r.cards.length })));
      const ready = allRows.filter(({ row }) => row.state === "ready");
      const pile: PileCard[] = ready.map(({ row, image, slots }) => {
        const c = row.candidate;
        const f = row.form;
        const textWords = c?.text_words ?? [];
        const fieldCount = Object.values(f).filter((v) => (typeof v === "string" ? v.trim() !== "" : v === true)).length;
        return {
          key: String(row.id), image, index: row.index, slots,
          words: [...textWords, f.player_names, f.team, f.subset, f.card_number, f.brand],
          textAmount: textWords.length || fieldCount,
          player: f.player_names, team: f.team, jersey: f.jersey_number, side: c?.side ?? null,
        };
      });
      const rowOf = new Map(ready.map(({ row }) => [String(row.id), row]));
      const pairing = pairPile(pile);
      const mergedRows: Item[] = [];
      for (const p of pairing.pairs) {
        const f = rowOf.get(p.front)!, back = rowOf.get(p.back)!;
        resolutions.current[f.id] = null;
        const m = mergeBackAuthority(f.form, back.form);
        mergedRows.push({ ...f, form: m.form, flags: [...(f.flags ?? []), ...p.flags, ...m.mismatches], preview2: back.preview, reviewed: false, pick: undefined });
      }
      for (const u of pairing.unpairedFronts) {
        const f = rowOf.get(u.key)!;
        mergedRows.push({ ...f, flags: [...(f.flags ?? []), ...u.flags] });
      }
      for (const u of pairing.unpairedBacks) {
        const b = rowOf.get(u.key)!;
        mergedRows.push({ ...b, name: `${b.name} (back only)`, flags: [...(b.flags ?? []), ...u.flags], finalBack: b.preview });
      }
      // the built rows already replaced their placeholders (flatMap above): the merged and
      // standalone rows replace every ready row of the pile; unreadable rows stay as they are
      const readyIds = new Set(ready.map(({ row }) => row.id));
      setItems((cur) => [...cur.filter((i) => !readyIds.has(i.id)), ...mergedRows]);
      const n = pairing.pairs.length;
      const left = pairing.unpairedFronts.length + pairing.unpairedBacks.length;
      const weak = pairing.pairs.filter((p) => p.flags.length).length;
      setMsg(`Paired ${n} card(s) by the text on the backs`
        + (weak ? ` - ${weak} flagged, compare front and back` : "")
        + (left ? ` (${left} photo(s) had no matching partner and stay as their own rows).` : "."));
      return;
    }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not process the drop.");
    }
  }, [hint, patch]);

  // The saved card's photos live on the harness (card-photos/<user>/<card>/) so
  // the eBay draft can reuse them. Best effort - a failed store never blocks the save.
  async function storePhotos(item: Item, cardId: string) {
    // S15 job rows: the harness copies the full-resolution photos from the job folder. A row the owner rotated by
    // hand takes the browser path below; a failed collect falls back to cutFinal on the original files.
    if (item.job && !item.finalFront && !item.finalBack) {
      const job = item.job;
      const names: [string, string] = [job.files[0].name, job.files[1].name];
      await saveJobRow({
        collect: async () => { await jobCall({ action: "collect", job: job.id, card: cardId, n: job.n }); },
        cutFinal: async (side) => {
          const cut = side === "front" ? job.frontCut : job.backCut;
          return cut ? (await cutFinal(job.files[cut.source], jobCutSpec(cut, names, job.work), cut.turns)).url : null;
        },
        upload: (side, url) => uploadPhoto(cardId, side, url),
        preview: { front: item.preview, back: item.preview2 },
      });
      return;
    }
    await storeFromBrowser(item, cardId);
  }

  async function uploadPhoto(cardId: string, side: "front" | "back", dataUrl: string) {
    const b64 = dataUrl.split(",")[1];
    if (!b64) return;
    try {
      await fetch("/api/card-photos", {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ cardId, side, image_b64: b64 }),
      });
    } catch { /* best effort */ }
  }

  async function storeFromBrowser(item: Item, cardId: string) {
    // WP7: the final photos cut from the original file; the small review thumbnails only for rows without one (the old photo path)
    const sides: ["front" | "back", string | undefined][] = [["front", item.finalFront ?? (item.finalBack ? undefined : item.preview)], ["back", item.finalBack ?? item.preview2]];
    for (const [side, dataUrl] of sides) if (dataUrl) await uploadPhoto(cardId, side, dataUrl);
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
    if (!savingIds.current.start(item.id)) return null; // already saving: a second click must not insert the card twice
    setSaving(savingIds.current.snapshot());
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
    } finally {
      savingIds.current.finish(item.id);
      setSaving(savingIds.current.snapshot());
    }
    return cardId;
  }

  const reviewed = items.filter((i) => i.state === "ready" && i.reviewed);
  const savingRef = useRef(false);
  async function confirmAll() {
    if (savingRef.current) return; // a second click must not double-insert
    savingRef.current = true;
    setConfirmingAll(true);
    try {
      let skipped = 0;
      for (const i of reviewed) {
        if (savingIds.current.has(i.id)) continue; // its own button is already saving it
        const res = resolutions.current[i.id];
        if (res) await confirm(i, res); // a card whose checklist check has not finished is left for its own button
        else skipped++;
      }
      if (skipped) setMsg(`${skipped} reviewed card(s) were still being checked against the checklist - confirm them separately.`);
    } finally {
      savingRef.current = false;
      setConfirmingAll(false);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Scan cards</h1>
        <p className="text-sm text-zinc-500">Drop, paste or pick photos. Each card is read, matched against your checklist, and shown for review. Nothing saves until you confirm it.</p>
      </div>
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void add([...e.dataTransfer.files]); }}
        className="flex flex-col items-center gap-3 rounded-lg border-2 border-dashed border-zinc-300 bg-white p-4 text-sm text-zinc-500 sm:p-6"
      >
        <span className="hidden sm:inline">Drop photos here, or paste (Ctrl+V)</span>
        <input type="file" accept="image/*" multiple onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ""; }}
          className="w-full max-w-md text-sm file:mr-3 file:min-h-10 file:rounded-md file:border-0 file:bg-zinc-900 file:px-4 file:text-sm file:font-medium file:text-white sm:w-auto pointer-fine:file:min-h-0 pointer-fine:file:py-1.5" />
        <input value={hint} onChange={(e) => setHint(e.target.value)} placeholder="Optional hint for the reader, e.g. 2026 Topps Chrome"
          className="input max-w-md" />
        <label className="flex w-full max-w-md items-center justify-between gap-2 text-xs text-zinc-500 sm:w-auto">Scanner DPI
          <input type="number" min={150} max={2400} value={scanDpi} onChange={(e) => setScanDpi(Number(e.target.value) || 600)}
            className="input ml-2 w-24" />
        </label>
      </div>
      {msg && <div role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{msg}</div>}
      <div className="space-y-3">
        {items.map((i) => (
          <Row key={i.id} item={i} saving={saving.has(i.id)} onChange={(p) => patch(i.id, p)} onConfirm={(r) => void confirm(i, r)} onResolve={(r) => { resolutions.current[i.id] = r; }} />
        ))}
      </div>
      {items.length > 0 && (
        <button disabled={reviewed.length === 0 || confirmingAll} onClick={confirmAll} className="btn-primary max-sm:w-full max-sm:justify-center">
          Confirm {reviewed.length} reviewed card{reviewed.length === 1 ? "" : "s"}
        </button>
      )}
    </div>
  );
}
