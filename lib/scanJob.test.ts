import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleScan, harnessPairJobFromEnv, type ScanDeps } from "./scanHandler.ts";
import { fallbackNote, FALLBACK_STATUSES, headerDpi, jobCutSpec, jobEligible, jobRows, jobWorkDpi, pollJob, saveJobRow, uprightRows, type JobStatus } from "./scanJob.ts";

const env = { HARNESS_SCAN_URL: "http://harness.invalid", NFL_MCP_TOKEN: "t" };
const toolResult = (inner: unknown) => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(inner) }] } });
/** A fetch that records every tool call and answers by tool name. */
function harness(answers: Record<string, unknown | (() => unknown)>) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const f = (async (_u: string, init: RequestInit) => {
    const p = JSON.parse(String(init.body)).params as { name: string; arguments: Record<string, unknown> };
    calls.push({ tool: p.name, args: p.arguments });
    const a = answers[p.name];
    return new Response(JSON.stringify(toolResult(typeof a === "function" ? (a as () => unknown)() : a)), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const deps = (f: typeof fetch): ScanDeps => ({ getUser: async () => "user-1", env, fetch: f });
const route = (body: unknown, f: typeof fetch) => handleScan("Bearer t", async () => body as never, deps(f));
const CARD = "11111111-2222-3333-4444-555555555555";

describe("job flow: the harness wrappers and the route", () => {
  it("start sends both copies and the work_dpi only when given", async () => {
    const h = harness({ split_pair_start: { job: "j1" } });
    const jobs = harnessPairJobFromEnv(env, h.f);
    assert.deepEqual(await jobs.startJob("A", "B", 259.87), { job: "j1" });
    await jobs.startJob("A", "B");
    assert.equal(h.calls[0].args.work_dpi, 259.87);
    assert.equal(h.calls[0].args.image_a_b64, "A");
    assert.equal("work_dpi" in h.calls[1].args, false);
  });

  it("the route starts, polls and collects with the signed-in user, never a body user", async () => {
    const h = harness({ split_pair_start: { job: "j1" }, split_pair_status: { status: "running" }, split_pair_collect: { ok: true } });
    assert.equal((await route({ job: { action: "start", a_b64: "A", b_b64: "B" } }, h.f)).status, 200);
    assert.deepEqual((await route({ job: { action: "status", job: "j1" } }, h.f)).json, { status: "running" });
    const c = await route({ job: { action: "collect", job: "j1", card: CARD, n: 2, user: "evil" } }, h.f);
    assert.equal(c.status, 200);
    assert.deepEqual(h.calls[2].args, { job: "j1", user: "user-1", card: CARD, n: 2 });
    assert.equal((await route({ job: { action: "collect", job: "j1", card: "../x", n: 1 } }, h.f)).status, 400);
  });

  it("a harness failure is a 502 with the harness's own text", async () => {
    const f = (async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: "disk full" }), { status: 200 })) as unknown as typeof fetch;
    const r = await route({ job: { action: "start", a_b64: "A", b_b64: "B" } }, f);
    assert.equal(r.status, 502);
    assert.match((r.json as { error: string }).error, /disk full/);
  });

  it("status polls do not eat the 20-a-minute scan budget", async () => {
    const h = harness({ split_pair_status: { status: "running" } });
    for (let i = 0; i < 30; i++) assert.equal((await route({ job: { action: "status", job: "j" } }, h.f)).status, 200);
  });
});

describe("job flow: status to rows, polling, fallback", () => {
  const ok: JobStatus = { status: "ok", dpi: 600, cards: [
    { card: 1, flags: ["low_fit"], front: { turns_ccw: 3, image_b64: "FF", cut_off: false }, back: { turns_ccw: 3, image_b64: "BB" } },
    { card: 2, flags: [], front: { turns_ccw: 0, image_b64: "F2" }, back: { image_b64: "B2", cut_off: true } },
    { card: 3, front: { turns_ccw: 0 }, back: { image_b64: "B3" } },
  ] };

  it("builds rows from the previews as they are (already upright) and maps cut_off to the border flag", () => {
    const rows = jobRows(ok);
    assert.equal(rows.length, 2);   // a card without both previews cannot be reviewed
    assert.equal(rows[0].front, "data:image/jpeg;base64,FF");
    assert.deepEqual(rows[0].flags, ["low_fit"]);
    assert.deepEqual(rows[1].flags, ["card_touches_scan_border"]);
    assert.equal(rows[1].card, 2);
  });

  it("running -> poll until the result arrives", async () => {
    const seq: JobStatus[] = [{ status: "running" }, { status: "running" }, ok];
    let slept = 0;
    const r = await pollJob(async () => seq.shift()!, { sleep: async () => { slept++; } });
    assert.equal(r.status, "ok");
    assert.equal(slept, 2);
  });

  it("gives up after the time limit and survives one failed status call", async () => {
    let t = 0, n = 0;
    await assert.rejects(pollJob(async () => ({ status: "running" }), { now: () => t, sleep: async (ms) => { t += ms; }, maxMs: 9000 }), /8 minutes/);
    const r = await pollJob(async () => { if (n++ === 0) throw new Error("blip"); return ok; }, { sleep: async () => {} });
    assert.equal(r.status, "ok");
  });

  it("no_cards / count_mismatch / layout_mismatch show the note and fall back", () => {
    for (const s of ["no_cards", "count_mismatch", "layout_mismatch"]) assert.ok(FALLBACK_STATUSES.has(s));
    const note = fallbackNote({ status: "count_mismatch", message: "a.jpg has 6 cards and b.jpg has 3" });
    assert.match(note, /measured path found nothing usable/);
    assert.match(note, /6 cards and b\.jpg has 3/);
  });
});

describe("job flow: turns_ccw, boxes and cutFinal fallback", () => {
  const box = { cx: 100, cy: 200, w: 300, h: 420, angle: 1.5 };
  const withFiles: JobStatus = { status: "ok", files: ["a.jpg", "b.jpg"], front_file: "b.jpg", back_file: "a.jpg", cards: [
    { card: 4, front: { turns_ccw: 1, image_b64: "F", box }, back: { turns_ccw: 0, image_b64: "B", box: { ...box, cx: 5 } } },
  ] };

  it("rotates a preview client-side only when its turns_ccw is nonzero", async () => {
    const calls: [string, number][] = [];
    const rows = await uprightRows(jobRows(withFiles), async (u, t) => { calls.push([u, t]); return `rot:${u}`; });
    assert.deepEqual(calls, [["data:image/jpeg;base64,F", 1]]);
    assert.equal(rows[0].front, "rot:data:image/jpeg;base64,F");
    assert.equal(rows[0].back, "data:image/jpeg;base64,B");
  });

  it("keeps each side's box and the upload it belongs to (front_file / back_file out of files)", () => {
    const [row] = jobRows(withFiles);
    assert.equal(row.frontCut?.source, 1);
    assert.equal(row.backCut?.source, 0);
    assert.equal(row.frontCut?.turns, 1);
    const spec = jobCutSpec(row.frontCut, ["a.jpg", "b.jpg"], [{ w: 10, h: 20 }, { w: 30, h: 40 }]);
    assert.deepEqual(spec, { fileName: "b.jpg", box, workW: 30, workH: 40 });
    assert.equal(jobCutSpec(undefined, ["a", "b"], [{ w: 1, h: 1 }, { w: 1, h: 1 }]), undefined);
  });

  it("no cut when the harness does not say which upload is the front, or the box is incomplete", () => {
    const [row] = jobRows({ ...withFiles, files: undefined });
    assert.equal(row.frontCut, undefined);
    const [row2] = jobRows({ status: "ok", files: ["a", "b"], front_file: "a", cards: [{ card: 1, front: { image_b64: "F", box: { cx: 1 } }, back: { image_b64: "B" } }] });
    assert.equal(row2.frontCut, undefined);
  });
});

describe("job flow: collect replaces the browser cut", () => {
  const io = (collect: () => Promise<void>, cutResult: (s: string) => string | null) => {
    const log = { cuts: [] as string[], uploads: [] as [string, string][] };
    return { log, io: {
      collect,
      cutFinal: async (side: "front" | "back") => { log.cuts.push(side); return cutResult(side); },
      upload: async (side: "front" | "back", url: string) => { log.uploads.push([side, url]); },
      preview: { front: "prev-f", back: "prev-b" },
    } };
  };

  it("a collected row never runs cutFinal or uploads from the browser", async () => {
    const t = io(async () => {}, () => "cut");
    assert.equal(await saveJobRow(t.io), "collected");
    assert.deepEqual(t.log, { cuts: [], uploads: [] });
  });

  it("a failed collect cuts both sides with cutFinal and uploads those, not the previews", async () => {
    const t = io(async () => { throw new Error("harness down"); }, (s) => `final-${s}`);
    assert.equal(await saveJobRow(t.io), "cut");
    assert.deepEqual(t.log.cuts, ["front", "back"]);
    assert.deepEqual(t.log.uploads, [["front", "final-front"], ["back", "final-back"]]);
  });

  it("a side cutFinal cannot do (or that throws) keeps the preview so the save never blocks", async () => {
    const log: [string, string][] = [];
    const r = await saveJobRow({
      collect: async () => { throw new Error("x"); },
      cutFinal: async (s) => { if (s === "back") throw new Error("decode"); return null; },
      upload: async (s, u) => { log.push([s, u]); },
      preview: { front: "prev-f", back: "prev-b" },
    });
    assert.equal(r, "cut");
    assert.deepEqual(log, [["front", "prev-f"], ["back", "prev-b"]]);
  });
});

describe("job flow: eligibility and the header DPI", () => {
  it("both files must be sheet-like", () => {
    assert.equal(jobEligible([{ width: 5000, height: 3500, dpi: null }, { width: 1200, height: 900, dpi: 300 }]), true);
    assert.equal(jobEligible([{ width: 5000, height: 3500, dpi: null }, { width: 1200, height: 900, dpi: 72 }]), false);
    assert.equal(jobEligible([{ width: 5000, height: 3500, dpi: null }]), false);
  });
  it("work_dpi is sent only from a real header value, scaled by the resize", () => {
    assert.equal(jobWorkDpi(null, 0.5), undefined);
    assert.equal(jobWorkDpi(600, 0.4331), 259.86);
  });
  it("reads JFIF, EXIF and PNG pHYs", () => {
    const jfif = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, 0x01, 0x2c, 0x01, 0x2c, 0, 0, 0xff, 0xd9]);
    assert.equal(headerDpi(jfif), 300);
    const noUnit = Uint8Array.from(jfif); noUnit[13] = 0;
    assert.equal(headerDpi(noUnit), null);
    // EXIF (big endian): one IFD entry XResolution = 600/1, unit inches
    const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x1a, 0, 5, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 0x02, 0x58, 0, 0, 0, 1];
    const exif = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, 8 + tiff.length, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff, 0xff, 0xd9]);
    assert.equal(headerDpi(exif), 600);
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 9, 0x70, 0x48, 0x59, 0x73, 0, 0, 0x0b, 0x12, 0, 0, 0x0b, 0x12, 1, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]);
    assert.equal(headerDpi(png), 71.98);   // 2834 px per metre
    assert.equal(headerDpi(Uint8Array.from([1, 2, 3])), null);
  });
});
