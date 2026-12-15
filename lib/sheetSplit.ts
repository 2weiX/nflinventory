// Sheet split (S15c): runs the Python crop service (tools/cropsheet) on a multi-card sheet photo and returns one
// cropped image per detected card. Harness-only: it spawns a local Python with opencv, which Vercel does not have.
// When that Python is missing the result is a plain "unavailable" state and the caller scans the photo as one card.

import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultExec, scrubbedEnv, sweepStaleTmpOnce, type ExecFn } from "./cardScan.ts";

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

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
// The cv2 probe answer per exec function (tests inject their own): a probe is a process spawn, and the answer does not
// change while the server runs. Only a success is kept for good; a failure is rechecked after a minute.
const PROBE_FAILURE_TTL_MS = 60_000;
const probeCache = new WeakMap<ExecFn, { ok: boolean; at: number }>();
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

  sweepStaleTmpOnce();
  const run = (file: string, args: string[], t: number) => exec(file, args, { timeout: t, env: { ...scrubbedEnv(process.env), ...scrubbedEnv(opts.env) }, cwd: dir, maxBuffer: 16 * 1024 * 1024 });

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
    const seen = probeCache.get(exec);
    if (seen && (seen.ok || Date.now() - seen.at < PROBE_FAILURE_TTL_MS)) {
      if (!seen.ok) return { ok: false, reason: "unavailable", message: UNAVAILABLE };
    } else {
      try {
        await run(python, ["-c", "import cv2, numpy"], 15_000);
        probeCache.set(exec, { ok: true, at: Date.now() });
      } catch {
        probeCache.set(exec, { ok: false, at: Date.now() });
        return { ok: false, reason: "unavailable", message: UNAVAILABLE };
      }
    }
  }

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
        if (opts.env?.CROPSHEET_PYTHON ?? process.env.CROPSHEET_PYTHON) console.warn(`CROPSHEET_PYTHON is set but the interpreter was not found: ${python}`);
        // the configured interpreter does not exist: same as no crop service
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

    // Records and files pair by the number in the file name (card_NN is record NN-1), never by sorted position:
    // a missing file would otherwise shift every later crop onto the wrong bbox. A record without a file is dropped.
    const files = new Map<number, string>();
    for (const f of await readdir(out).catch(() => [] as string[])) {
      const m = /^card_(\d+)\.jpg$/.exec(f);
      if (m) files.set(Number(m[1]) - 1, f);
    }
    const crops: SheetCrop[] = [];
    for (let i = 0; i < records.length; i++) {
      const file = files.get(i);
      if (!file) continue;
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
