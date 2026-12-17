// S15 job scan flow (guide section 8, app half): the pure core of the "measured engine" path for a
// scanner pair. The page starts a harness job (split_pair_start), polls it, builds review rows from the
// result and, on confirm, has the harness copy the full-resolution photos (split_pair_collect).

import type { CutBox, CutSpec } from "./finalCut.ts";

export type JobSide = { turns_ccw?: number; orientation_source?: string; fit?: number; cut_off?: boolean; box?: Partial<CutBox>; image_b64?: string; file?: string };
export type JobCard = { card: number; flags?: string[]; front: JobSide; back: JobSide };
/** files = the two uploads in the order sent (A, B); front_file / back_file name which one the harness chose. */
export type JobStatus = { status: string; dpi?: number; cards?: JobCard[]; note?: string; message?: string; files?: string[]; front_file?: string; back_file?: string };

/** The result statuses after which the existing per-file scan_sheet path takes over. */
export const FALLBACK_STATUSES = new Set(["no_cards", "count_mismatch", "layout_mismatch"]);

export const JOB_POLL_MS = 3000;
export const JOB_MAX_MS = 8 * 60 * 1000;
export const JOB_LABEL = "Scanner pair processed by the measured engine";
/** Two work copies share ONE request to /api/scan (Vercel caps a body at ~4.5 MB): 2.1 MB of base64 each. */
export const JOB_MAX_B64 = 2_100_000;

/** The scanner DPI written in a file header: JFIF APP0 density, EXIF XResolution or PNG pHYs. null when absent or not a real value. */
export function headerDpi(b: Uint8Array): number | null {
  const sane = (v: number) => (Number.isFinite(v) && v >= 50 && v <= 4800 ? Math.round(v * 100) / 100 : null);
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let p = 8; p + 12 <= b.length;) {
      const len = dv.getUint32(p);
      const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
      if (type === "pHYs" && len >= 9 && b[p + 16] === 1) return sane(dv.getUint32(p + 8) * 0.0254);
      if (type === "IDAT" || type === "IEND") return null;
      p += 12 + len;
    }
    return null;
  }
  if (!(b.length > 4 && b[0] === 0xff && b[1] === 0xd8)) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let jfif: number | null = null;
  for (let p = 2; p + 4 <= b.length;) {
    if (b[p] !== 0xff) break;
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0xda || m === 0xd9) break;
    const len = dv.getUint16(p + 2);
    const s = p + 4;
    const isTag = (t: string) => [...t].every((c, i) => b[s + i] === c.charCodeAt(0));
    if (m === 0xe0 && isTag("JFIF\0") && len >= 16) {
      const unit = b[s + 7], x = dv.getUint16(s + 8);
      if (unit === 1) jfif = sane(x);
      else if (unit === 2) jfif = sane(x * 2.54);
    }
    if (m === 0xe1 && isTag("Exif\0\0") && s + 14 <= b.length) {
      const exif = exifXResolution(dv, s + 6, Math.min(b.length, p + 2 + len));
      if (exif != null) return exif;
    }
    p += 2 + len;
  }
  return jfif;

  function exifXResolution(d: DataView, t: number, end: number): number | null {
    const le = d.getUint16(t) === 0x4949;
    const u16 = (o: number) => d.getUint16(o, le), u32 = (o: number) => d.getUint32(o, le);
    if (t + 8 > end || u16(t + 2) !== 42) return null;
    const ifd = t + u32(t + 4);
    if (ifd + 2 > end) return null;
    const n = u16(ifd);
    let x: number | null = null, unit = 2;
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (e + 12 > end) break;
      const tag = u16(e);
      if (tag === 0x011a) {
        const o = t + u32(e + 8);
        if (o + 8 <= end) { const den = u32(o + 4); if (den) x = u32(o) / den; }
      } else if (tag === 0x0128) unit = u16(e + 8);
    }
    if (x == null) return null;
    return sane(unit === 3 ? x * 2.54 : x);
  }
}

/** A flatbed sheet: long edge >= 2000 px, or a header DPI >= 300. */
export function sheetLike(width: number, height: number, dpi: number | null): boolean {
  return Math.max(width, height) >= 2000 || (dpi ?? 0) >= 300;
}

/** The job flow runs for exactly two files, both sheet-like. */
export function jobEligible(sheets: { width: number; height: number; dpi: number | null }[]): boolean {
  return sheets.length === 2 && sheets.every((s) => sheetLike(s.width, s.height, s.dpi));
}

/** The work_dpi to send: only a real header DPI, scaled by the resize factor. Otherwise omitted (the harness estimates). */
export function jobWorkDpi(headerDpiValue: number | null, resizeFactor: number): number | undefined {
  return headerDpiValue ? Math.round(headerDpiValue * resizeFactor * 100) / 100 : undefined;
}

/** The ONE work_dpi of a job pair: both scanner DPIs equal and both copies resized by the same factor.
 * undefined when that does not hold - one number would then be wrong for one of the two files. */
export function jobPairWorkDpi(dpiA: number, dpiB: number, kA: number, kB: number): number | undefined {
  if (!(dpiA > 0) || !(dpiB > 0) || Math.abs(dpiA - dpiB) >= 1 || Math.abs(kA - kB) >= 0.001) return undefined;
  return Math.round(dpiA * kA * 100) / 100;
}

export const dataUrl = (b64: string) => `data:image/jpeg;base64,${b64}`;

/** Where one side's box lives: which upload (0 = the first file sent, 1 = the second) and the box on its work copy. */
export type JobCut = { source: 0 | 1; box: CutBox; turns: number };
export type JobRow = { card: number; front: string; back: string; flags: string[]; frontTurns: number; backTurns: number; frontCut?: JobCut; backCut?: JobCut };

const boxOf = (b: Partial<CutBox> | undefined): CutBox | undefined =>
  b && [b.cx, b.cy, b.w, b.h, b.angle].every((n) => typeof n === "number" && Number.isFinite(n)) ? (b as CutBox) : undefined;

/** Which upload is the front: the harness names front_file / back_file out of `files` (the order we sent). null when it does not say. */
function frontSource(r: JobStatus): 0 | 1 | null {
  const [a, b] = r.files ?? [];
  if (!a || !b || a === b) return null;
  if (r.front_file === a || r.back_file === b) return 0;
  if (r.front_file === b || r.back_file === a) return 1;
  return null;
}

/** Review rows from an ok job. The previews are already upright (turns applied harness-side); turns_ccw is kept per
 * side so uprightRows can still turn a preview that reports one. cut_off is the border flag. */
export function jobRows(r: JobStatus): JobRow[] {
  const fs = frontSource(r);
  const cutOf = (side: JobSide, source: 0 | 1 | null): JobCut | undefined => {
    const box = boxOf(side.box);
    return box && source !== null ? { source, box, turns: side.turns_ccw ?? 0 } : undefined;
  };
  return (r.cards ?? []).flatMap((c) => {
    if (!c.front?.image_b64 || !c.back?.image_b64) return [];
    const flags = [...(c.flags ?? [])];
    if ((c.front.cut_off || c.back.cut_off) && !flags.includes("card_touches_scan_border")) flags.push("card_touches_scan_border");
    return [{
      card: c.card, front: dataUrl(c.front.image_b64), back: dataUrl(c.back.image_b64), flags,
      frontTurns: c.front.turns_ccw ?? 0, backTurns: c.back.turns_ccw ?? 0,
      frontCut: cutOf(c.front, fs), backCut: cutOf(c.back, fs === null ? null : fs === 0 ? 1 : 0),
    }];
  });
}

/** Client-side preview rotation, only where turns_ccw is nonzero (normally none: the harness previews are upright). */
export async function uprightRows(rows: JobRow[], rotate: (dataUrl: string, turnsCcw: number) => Promise<string>): Promise<JobRow[]> {
  return Promise.all(rows.map(async (row) => ({
    ...row,
    front: row.frontTurns % 4 ? await rotate(row.front, row.frontTurns) : row.front,
    back: row.backTurns % 4 ? await rotate(row.back, row.backTurns) : row.back,
  })));
}

/** What the browser needs to cut one side from the original file: the CutSpec, plus which dropped file it is. */
export function jobCutSpec(cut: JobCut | undefined, fileNames: [string, string], work: [{ w: number; h: number }, { w: number; h: number }]): CutSpec | undefined {
  if (!cut) return undefined;
  return { fileName: fileNames[cut.source], box: cut.box, workW: work[cut.source].w, workH: work[cut.source].h };
}

/** What the owner reads when the measured path found nothing usable. */
export function fallbackNote(r: JobStatus): string {
  const why = (r.note || r.message || "").trim();
  return `The measured path found nothing usable (${r.status}${why ? `: ${why}` : ""}) - scanning each file on its own instead.`;
}

/** Polls until the job leaves "running". Throws on the time limit; a status call that fails once is retried on the next tick. */
export async function pollJob(
  status: () => Promise<JobStatus>,
  opts: { sleep?: (ms: number) => Promise<void>; now?: () => number; intervalMs?: number; maxMs?: number } = {},
): Promise<JobStatus> {
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((res) => setTimeout(res, ms)));
  const now = opts.now ?? Date.now;
  const start = now();
  let failures = 0;
  for (;;) {
    try {
      const r = await status();
      failures = 0;
      if (r.status !== "running") return r;
    } catch (e) {
      if (++failures >= 3) throw e;
    }
    if (now() - start >= (opts.maxMs ?? JOB_MAX_MS)) throw new Error("The measured engine took longer than 8 minutes.");
    await sleep(opts.intervalMs ?? JOB_POLL_MS);
  }
}

/** Saves one job row's final photos. The harness collect (full resolution from the job folder) replaces the browser cut;
 * when it fails each side goes through cutFinal on the original file, and a side cutFinal cannot do keeps the review
 * preview, so a save never blocks. */
export async function saveJobRow(io: {
  collect: () => Promise<void>;
  cutFinal: (side: "front" | "back") => Promise<string | null>;
  upload: (side: "front" | "back", dataUrl: string) => Promise<void>;
  preview: { front?: string; back?: string };
}): Promise<"collected" | "cut"> {
  try { await io.collect(); return "collected"; } catch { /* fall through to the browser cut */ }
  for (const side of ["front", "back"] as const) {
    const url = (await io.cutFinal(side).catch(() => null)) ?? io.preview[side];
    if (url) await io.upload(side, url);
  }
  return "cut";
}
