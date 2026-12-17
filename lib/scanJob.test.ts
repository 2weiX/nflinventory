// S15 job scan flow, node:test suite (the brief's named cases). The harness is mocked at its transport, the fetch
// that callHarnessTool posts through, so the real wrappers, polling, row building and save logic all run.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { harnessPairJobFromEnv } from "./scanHandler.ts";

/** node:test has no vi.fn: a stub that records its calls on .calls, like the vitest mock. */
/* eslint-disable @typescript-eslint/no-explicit-any */
function stubAsync<T extends (...a: any[]) => unknown>(fn: T): T & { calls: any[][] } {
  const calls: any[][] = [];
  const wrapped = ((...args: any[]) => { calls.push(args); return fn(...args); }) as T & { calls: any[][] };
  wrapped.calls = calls;
  return wrapped;
}
import { fallbackNote, FALLBACK_STATUSES, jobRows, pollJob, saveJobRow, type JobStatus, jobPairWorkDpi } from "./scanJob.ts";

const env = { HARNESS_SCAN_URL: "http://harness.invalid", NFL_MCP_TOKEN: "t" };

/** A fetch that answers each harness tool call from a queue (the last answer repeats) and records the calls. */
function mockHarness(answers: Record<string, unknown[] | Error>) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const fetchMock = (async (_url: string, init: RequestInit) => {
    const p = JSON.parse(String(init.body)).params as { name: string; arguments: Record<string, unknown> };
    calls.push({ tool: p.name, args: p.arguments });
    const a = answers[p.name];
    if (a instanceof Error) return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: a.message }), { status: 200 });
    const next = a.length > 1 ? a.shift() : a[0];
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(next) }] } }), { status: 200 });
  });
  return { f: fetchMock as unknown as typeof fetch, calls, fetchMock };
}

const okJob: JobStatus = { status: "ok", dpi: 600, cards: [
  { card: 1, flags: ["low_fit"], front: { turns_ccw: 0, image_b64: "F1" }, back: { turns_ccw: 0, image_b64: "B1" } },
  { card: 2, flags: [], front: { image_b64: "F2" }, back: { image_b64: "B2", cut_off: true } },
] };

describe("job status -> rows", () => {
  it("builds one review row per card from the harness previews, cut_off mapped to the border flag", async () => {
    const h = mockHarness({ split_pair_status: [okJob] });
    const status = await harnessPairJobFromEnv(env, h.f).jobStatus("j1");
    assert.deepEqual(h.calls[0], { tool: "split_pair_status", args: { job: "j1" } });
    const rows = jobRows(status);
    assert.deepEqual(rows.map((r) => r.card), [1, 2]);
    assert.equal(rows[0].front, "data:image/jpeg;base64,F1");
    assert.equal(rows[0].back, "data:image/jpeg;base64,B1");
    assert.deepEqual(rows[0].flags, ["low_fit"]);
    assert.deepEqual(rows[1].flags, ["card_touches_scan_border"]);
  });
});

describe("running -> poll", () => {
  it("keeps polling split_pair_status until the job leaves running", async () => {
    const h = mockHarness({ split_pair_status: [{ status: "running" }, { status: "running" }, okJob] });
    const jobs = harnessPairJobFromEnv(env, h.f);
    const sleep = stubAsync(async () => {});
    const r = await pollJob(() => jobs.jobStatus("j1"), { sleep });
    assert.equal(r.status, "ok");
    assert.equal(h.calls.filter((c) => c.tool === "split_pair_status").length, 3);
    assert.equal(sleep.calls.length, 2);
  });
});

describe("no_cards -> fallback message", () => {
  it("a no_cards result is a fallback status and the note says the measured path found nothing usable", async () => {
    const h = mockHarness({ split_pair_status: [{ status: "no_cards", note: "no cards on the sheet" }] });
    const r = await pollJob(() => harnessPairJobFromEnv(env, h.f).jobStatus("j1"), { sleep: async () => {} });
    assert.equal(FALLBACK_STATUSES.has(r.status), true);
    const msg = fallbackNote(r);
    assert.match(msg, /measured path found nothing usable/);
    assert.ok(String(msg).includes("no_cards"));
    assert.ok(String(msg).includes("no cards on the sheet"));
    assert.match(msg, /scanning each file on its own/);
  });
});

describe("collect replaces cutFinal", () => {
  it("a successful split_pair_collect saves the row without any browser cut or upload", async () => {
    const h = mockHarness({ split_pair_collect: [{ ok: true }] });
    const jobs = harnessPairJobFromEnv(env, h.f);
    const cutFinal = stubAsync(async () => "cut");
    const upload = stubAsync(async () => {});
    const r = await saveJobRow({
      collect: async () => { await jobs.collect("user-1", "j1", "card-uuid", 2); },
      cutFinal, upload, preview: { front: "pf", back: "pb" },
    });
    assert.equal(r, "collected");
    assert.deepEqual(h.calls, [{ tool: "split_pair_collect", args: { job: "j1", user: "user-1", card: "card-uuid", n: 2 } }]);
    assert.equal(cutFinal.calls.length, 0);
    assert.equal(upload.calls.length, 0);
  });
});

describe("cutFinal on collect failure", () => {
  it("falls back to cutFinal for both sides and uploads those cuts", async () => {
    const h = mockHarness({ split_pair_collect: new Error("disk full") });
    const jobs = harnessPairJobFromEnv(env, h.f);
    const cutFinal = stubAsync(async (side: "front" | "back") => `final-${side}`);
    const upload = stubAsync(async (_side: "front" | "back", _url: string) => {});
    const r = await saveJobRow({
      collect: async () => { await jobs.collect("user-1", "j1", "card-uuid", 2); },
      cutFinal, upload, preview: { front: "pf", back: "pb" },
    });
    assert.equal(r, "cut");
    assert.deepEqual(cutFinal.calls.map((c) => c[0]), ["front", "back"]);
    assert.deepEqual(upload.calls, [["front", "final-front"], ["back", "final-back"]]);
  });

  it("keeps the review preview for a side cutFinal cannot cut, so the save never blocks", async () => {
    const upload = stubAsync(async (_side: "front" | "back", _url: string) => {});
    await saveJobRow({
      collect: async () => { throw new Error("harness down"); },
      cutFinal: async (side: "front" | "back") => { if (side === "back") throw new Error("decode"); return null; },
      upload, preview: { front: "pf", back: "pb" },
    });
    assert.deepEqual(upload.calls, [["front", "pf"], ["back", "pb"]]);
  });
});

describe("jobPairWorkDpi (the one work_dpi of a job pair)", () => {
  it("both copies at the same factor and the same scanner DPI give dpi x factor", () => {
    assert.equal(jobPairWorkDpi(600, 600, 0.6121, 0.6121), 367.26);
    assert.equal(jobPairWorkDpi(600, 600, 1, 1), 600);
  });
  it("different resize factors give no value: one number would be wrong for one file (the 17 Dec 15:53 failure)", () => {
    assert.equal(jobPairWorkDpi(600, 600, 0.6121, 0.7178), undefined);
  });
  it("different scanner DPIs give no value", () => {
    assert.equal(jobPairWorkDpi(600, 300, 0.5, 0.5), undefined);
  });
});
