import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExecFn } from "./cardScan.ts";
import { splitSheet, SPLIT_TIMEOUT_MS } from "./sheetSplit.ts";
import { MAX_SHEET_CROPS, scanRequest, handleScan, type ScanDeps } from "./scanHandler.ts";
import type { SplitResult } from "./sheetSplit.ts";

const SHEET = Buffer.from("fakesheet");
const REC = (n: number) => ({ bbox: [n, 0, 600, 440], long_px: 2400, short_px: 1700, refined: n % 2 === 0 });

/** Fake python: records the call, writes card_NN.jpg into the -o dir, and prints the JSON like split_sheet.py. */
function fakeSplit(count: number) {
  const calls: { file: string; args: string[]; timeout: number; opts: { env?: Record<string, string | undefined> } }[] = [];
  const exec: ExecFn = async (file, args, opts) => {
    calls.push({ file, args, timeout: opts.timeout, opts: { env: (opts as { env?: Record<string, string | undefined> }).env } });
    if (args[0] === "-c") return { stdout: "" };
    const out = args[args.indexOf("-o") + 1];
    await mkdir(out, { recursive: true });
    for (let i = 1; i <= count; i++) await writeFile(path.join(out, `card_${String(i).padStart(2, "0")}.jpg`), `crop${i}`);
    return { stdout: JSON.stringify(Array.from({ length: count }, (_, i) => REC(i))) };
  };
  return { exec, calls };
}
const withVenv = { root: "/repo", exists: () => true, env: { CROPSHEET_PYTHON: "/repo/tools/cropsheet/.venv/bin/python" } };

test("splitSheet: env python, refine flag, JSON in and crops out, temp dir removed", async () => {
  const { exec, calls } = fakeSplit(3);
  const r = await splitSheet(SHEET, "image/jpeg", { ...withVenv, exec });
  assert.ok(r.ok);
  assert.equal(r.crops.length, 3);
  assert.equal(r.crops[1].buffer.toString(), "crop2");
  assert.deepEqual(r.crops[1].bbox, [1, 0, 600, 440]);
  assert.equal(r.crops[0].refined, true);
  assert.equal(r.crops[1].refined, false);
  assert.equal(calls.length, 1);
  // the interpreter comes from the environment (CROPSHEET_PYTHON); the venv path
  // must never appear in code - Turbopack's tracer followed it and panicked
  assert.equal(calls[0].file, withVenv.env.CROPSHEET_PYTHON);
  assert.equal(calls[0].opts?.env?.CROPSHEET_PYTHON, "/repo/tools/cropsheet/.venv/bin/python");
  assert.ok(calls[0].args.includes("--refine"));
  assert.equal(calls[0].timeout, SPLIT_TIMEOUT_MS);
  assert.equal(SPLIT_TIMEOUT_MS, 90_000);
  const work = path.dirname(calls[0].args[1]);
  assert.ok(!(await readdir(path.dirname(work))).includes(path.basename(work)), "temp dir removed");
  assert.ok(path.dirname(work) === tmpdir());
});

test("splitSheet: venv missing and system python has no opencv -> unavailable, no split attempted", async () => {
  const calls: string[][] = [];
  const exec: ExecFn = async (_f, args) => { calls.push(args); throw new Error("No module named cv2"); };
  const r = await splitSheet(SHEET, "image/jpeg", { root: "/repo", exists: () => false, exec });
  assert.ok(!r.ok);
  assert.equal(r.reason, "unavailable");
  assert.match(r.message, /single card/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "-c");
});

test("splitSheet: venv missing but system python has opencv -> falls back to python3", async () => {
  const { exec, calls } = fakeSplit(2);
  const r = await splitSheet(SHEET, "image/png", { root: "/repo", exists: () => false, exec });
  assert.ok(r.ok);
  assert.equal(calls[1].file, "python3");
});

test("splitSheet: timeout, crash and garbage output are plain-word failures", async () => {
  const killed: ExecFn = async () => { throw Object.assign(new Error("boom"), { killed: true }); };
  const t = await splitSheet(SHEET, "image/jpeg", { ...withVenv, exec: killed });
  assert.ok(!t.ok && t.reason === "timeout");
  const crashed: ExecFn = async () => { throw new Error("exit 1"); };
  const c = await splitSheet(SHEET, "image/jpeg", { ...withVenv, exec: crashed });
  assert.ok(!c.ok && c.reason === "failed");
  const junk: ExecFn = async () => ({ stdout: "not json" });
  const j = await splitSheet(SHEET, "image/jpeg", { ...withVenv, exec: junk });
  assert.ok(!j.ok && j.reason === "failed");
});

// --- route, sheet mode -----------------------------------------------------------------------------

const crops = (n: number): SplitResult => ({
  ok: true,
  crops: Array.from({ length: n }, (_, i) => ({ buffer: Buffer.from(`crop${i + 1}`), bbox: [i * 700, 0, 600, 440] as [number, number, number, number], long_px: 2400, refined: true })),
});
const result = (no: string) => ({ candidate: { card_number: no } as never, provider: "anthropic" as const, model: "m" });
let user = 0;
/** The only handle the handler gets is auth.getUser: there is nothing to write to, and the test counts the calls. */
function setup(split: SplitResult, scan?: ScanDeps["scan"]) {
  const authCalls: string[] = [];
  const scanned: string[] = [];
  const deps: ScanDeps = {
    getUser: async (t) => { authCalls.push(t); return t === "good" ? `sheet-user-${++user}` : null; },
    splitSheet: async () => split,
    scan: scan ?? (async (input) => { scanned.push(Buffer.from(input.imageB64, "base64").toString()); return result(String(scanned.length)); }),
  };
  const body = (extra = {}) => async () => ({ image_b64: SHEET.toString("base64"), media_type: "image/jpeg", sheet: true, ...extra });
  return { deps, authCalls, scanned, body };
}

test("sheet mode: a 3-crop sheet gives 3 candidates, each with its bbox and crop; no db handle is touched", async () => {
  const { deps, scanned, body } = setup(crops(3));
  const r = await handleScan("Bearer good", body(), deps);
  assert.equal(r.status, 200);
  const j = r.json as any;
  assert.equal(j.sheet, true);
  assert.equal(j.cards.length, 3);
  assert.deepEqual(j.cards.map((c: any) => c.index), [1, 2, 3]);
  assert.deepEqual(j.cards[2].bbox, [1400, 0, 600, 440]);
  assert.equal(Buffer.from(j.cards[1].image_b64, "base64").toString(), "crop2");
  assert.ok(j.cards.every((c: any) => c.result.candidate));
  assert.deepEqual(scanned.sort(), ["crop1", "crop2", "crop3"]);
  assert.equal(j.skipped, 0);
});

test("sheet mode: unauthenticated is refused before the body is read or anything is split", async () => {
  let read = false, split = false;
  const deps: ScanDeps = { getUser: async () => null, splitSheet: async () => { split = true; return crops(1); } };
  const r = await handleScan("Bearer bad", async () => { read = true; return null; }, deps);
  assert.equal(r.status, 401);
  assert.ok(!read && !split);
});

test("sheet mode: more than 12 crops -> first 12 read, the rest skipped with a note", async () => {
  const { deps, scanned, body } = setup(crops(15));
  const j = (await handleScan("Bearer good", body(), deps)).json as any;
  assert.equal(j.cards.length, MAX_SHEET_CROPS);
  assert.equal(scanned.length, MAX_SHEET_CROPS);
  assert.equal(j.skipped, 3);
  assert.match(j.note, /15 cards/);
});

test("sheet mode: one failing crop does not sink the sheet", async () => {
  const { deps, body } = setup(crops(3), async (input) => {
    if (Buffer.from(input.imageB64, "base64").toString() === "crop2") throw new Error("model down");
    return result("1");
  });
  const j = (await handleScan("Bearer good", body(), deps)).json as any;
  assert.ok("result" in j.cards[0] && "error" in j.cards[1] && "result" in j.cards[2]);
  assert.match(j.cards[1].error, /Scan failed/);
});

test("sheet mode: crop service unavailable -> 503 with the flag; zero crops likewise", async () => {
  const off = setup({ ok: false, reason: "unavailable", message: "The crop service is not set up" });
  const r = await handleScan("Bearer good", off.body(), off.deps);
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { error: "The crop service is not set up", unavailable: true });
  const none = setup(crops(0));
  const r2 = await handleScan("Bearer good", none.body(), none.deps);
  assert.equal(r2.status, 503);
  assert.equal((r2.json as any).unavailable, true);
});

test("sheet false keeps the single-card path: no split, one scan, plain result", async () => {
  const { deps, scanned } = setup(crops(3));
  let split = false;
  deps.splitSheet = async () => { split = true; return crops(3); };
  deps.fetch = (async () => Response.json({ content: [{ type: "text", text: '{"card_number":"9","player_names":"A"}' }] })) as unknown as typeof fetch;
  deps.env = { SCAN_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" };
  const r = await handleScan("Bearer good", async () => ({ image_b64: SHEET.toString("base64"), media_type: "image/jpeg" }), deps);
  assert.equal(r.status, 200);
  assert.ok(!split && scanned.length === 0);
  assert.equal((r.json as any).candidate.card_number, "9");
});

test("scanRequest reads the multipart sheet flag", async () => {
  const { deps } = setup(crops(2));
  const form = new FormData();
  form.set("file", new File([SHEET], "s.jpg", { type: "image/jpeg" }));
  form.set("sheet", "true");
  const req = new Request("http://x/api/scan", { method: "POST", headers: { authorization: "Bearer good" }, body: form });
  const { status, json } = await scanRequest(req, { auth: { getUser: async () => ({ data: { user: { id: "multipart-user" } } }) } }, deps);
  assert.equal(status, 200);
  assert.equal((json as any).cards.length, 2);
});
