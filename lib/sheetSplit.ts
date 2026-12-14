// Sheet split (S15c): runs the Python crop service (tools/cropsheet) on a multi-card sheet photo and returns one
// cropped image per detected card. Harness-only: it spawns a local Python with opencv, which Vercel does not have.
// When that Python is missing the result is a plain "unavailable" state and the caller scans the photo as one card.

import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultExec, sweepStaleTmpOnce, type ExecFn } from "./cardScan.ts";

export const SPLIT_TIMEOUT_MS = 90_000;
export const CROP_MAX_EDGE = 1600; // crops are scanned and previewed, so they are downsized like single photos

export type SheetCrop = {
  buffer: Buffer;
  /** [x, y, w, h] in the original sheet's pixels. */
  bbox: [number, number, number, number];
  long_px: number;
  refined: boolean;
  /** The band passed the physical size guard (split_sheet's size_ok). */
  size_ok: boolean;
};

export type SplitResult =
  | { ok: true; crops: SheetCrop[] }
  | { ok: false; reason: "unavailable" | "timeout" | "failed"; message: string };

export type SplitOptions = {
  exec?: ExecFn;
  root?: string;
  timeoutMs?: number;
  /** Spawn environment override; tests inject CROPSHEET_PYTHON here. */
  env?: Record<string, string | undefined>;
  /** Interpreter-existence probe; the tests inject it. The default trusts the
   * env and never touches the filesystem: Turbopack's tracer treats a dynamic
   * path into exists/stat as whole-project tracing and fails the build. A
   * missing interpreter surfaces as an ENOENT from the spawn below, which maps
   * to the same unavailable answer as a failed cv2 probe. */
  exists?: (p: string) => boolean;
  scanScale?: number;
  /** Sheet grid, validated ints 1..4 by the caller; default 3 rows x 2 columns. */
  rows?: number;
  cols?: number;
};

export const DEFAULT_ROWS = 3;
export const DEFAULT_COLS = 2;

/** Whether bare python3 has cv2+numpy, remembered so each sheet doesn't pay a probe spawn. A failure is retried after a minute. */
let probe: { ok: boolean; at: number } | null = null;
export const resetProbeCache = () => { probe = null; };
const PROBE_FAIL_TTL_MS = 60_000;

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
const UNAVAILABLE = "The crop service is not set up on this server.";

type Record_ = { bbox: [number, number, number, number]; long_px: number; refined?: boolean; size_ok?: boolean };

export async function splitSheet(image: Buffer, mediaType: string, opts: SplitOptions = {}): Promise<SplitResult> {
  const exec = opts.exec ?? defaultExec;
  const root = opts.root ?? process.cwd();
  const timeout = opts.timeoutMs ?? SPLIT_TIMEOUT_MS;
  const dir = path.join(root, "tools", "cropsheet");
  // Python resolution NEVER names the venv path in code: Turbopack's file tracer
  // evaluates path/template constants, followed the .venv/bin/python symlink out
  // of the project root, and panicked the build. The venv interpreter comes from
  // the environment instead (CROPSHEET_PYTHON, set by the harness runtime); the
  // code-visible fallback is bare "python3" with a cv2 probe. Also excluded via
  // outputFileTracingExcludes in next.config.ts. See the panic fix 2026-12-01.

  const run = (file: string, args: string[], t: number) => exec(file, args, { timeout: t, env: { ...process.env, ...opts.env }, cwd: dir, maxBuffer: 16 * 1024 * 1024 });

  const exists = opts.exists ?? ((): boolean => {
    // The default never touches the filesystem: Turbopack's tracer treats a
    // dynamic path into exists/stat as whole-project tracing and fails the
    // build. A missing interpreter surfaces as an ENOENT from the spawn below,
    // which maps to the same unavailable answer as a failed cv2 probe.
    return true;
  });
  let python = (opts.env ?? process.env).CROPSHEET_PYTHON ?? "";
  if (!python || !exists(python)) {
    // No env-configured interpreter: system python3 only counts if it has opencv.
    python = "python3";
    if (!probe || (!probe.ok && Date.now() - probe.at > PROBE_FAIL_TTL_MS)) {
      try {
        await run(python, ["-c", "import cv2, numpy"], 15_000);
        probe = { ok: true, at: Date.now() };
      } catch {
        probe = { ok: false, at: Date.now() };
      }
    }
    if (!probe.ok) return { ok: false, reason: "unavailable", message: UNAVAILABLE };
  }

  await sweepStaleTmpOnce();
  const work = await mkdtemp(path.join(tmpdir(), "nflsheet-"));
  try {
    const src = path.join(work, `sheet.${EXT[mediaType] ?? "jpg"}`);
    const out = path.join(work, "crops");
    await writeFile(src, image);
    const args = [path.join(dir, "split_sheet.py"), src, "-o", out, "--refine", "--max-edge", String(CROP_MAX_EDGE), "--rows", String(opts.rows ?? DEFAULT_ROWS), "--cols", String(opts.cols ?? DEFAULT_COLS)];
    if (opts.scanScale) args.push("--scan-scale", String(opts.scanScale));

    let stdout: string;
    try {
      ({ stdout } = await run(python, args, timeout));
    } catch (e) {
      const err = e as { killed?: boolean; code?: unknown };
      if (err.killed || err.code === "ETIMEDOUT") {
        return { ok: false, reason: "timeout", message: "Splitting the sheet took too long. Try a smaller photo or scan the cards one by one." };
      }
      if (err.code === "ENOENT") {
        // the configured interpreter does not exist: same as no crop service, but say so, since the owner set it
        if (opts.env?.CROPSHEET_PYTHON ?? process.env.CROPSHEET_PYTHON) console.warn(`CROPSHEET_PYTHON is set but not found: ${python}`);
        return { ok: false, reason: "unavailable", message: UNAVAILABLE };
      }
      return { ok: false, reason: "failed", message: "Could not split that sheet. Scan the cards one by one." };
    }

    let records: Record_[];
    try {
      records = JSON.parse(stdout);
      if (!Array.isArray(records)) throw new Error("not a list");
    } catch {
      return { ok: false, reason: "failed", message: "The crop service gave an unreadable answer. Scan the cards one by one." };
    }

    // Pair by the file's own number (card_NN.jpg = record NN-1), never by position in a sorted listing: a missing
    // file must drop that one crop, not shift every later crop onto the wrong bbox.
    const present = new Set(await readdir(out).catch(() => [] as string[]));
    const crops: SheetCrop[] = [];
    for (let i = 0; i < records.length; i++) {
      const file = `card_${String(i + 1).padStart(2, "0")}.jpg`;
      if (!present.has(file)) continue;
      crops.push({
        buffer: await readFile(path.join(out, file)),
        bbox: records[i].bbox,
        long_px: records[i].long_px,
        refined: !!records[i].refined,
        size_ok: !!records[i].size_ok,
      });
    }
    return { ok: true, crops };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
