

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleScan, handleSheet, harnessScanFromEnv, type HarnessScan, type ScanDeps, type ScanReply, type SheetScanResult } from "./scanHandler.ts";
type Deps = ScanDeps;
describe("S15d: the harness fallback", () => {
  const baseBody = {
    image_b64: Buffer.from("fake-jpeg").toString("base64"),
    media_type: "image/jpeg",
    hint: "2026 Topps Chrome",
    rows: 3,
    cols: 2,
  };

  function depsWith(harnessScan?: HarnessScan, env?: Record<string, string | undefined>): Deps {
    return {
      getUser: async () => "user-1",
      harnessScan,
      env,
      splitSheet: async () => ({ ok: false, reason: "unavailable", message: "The crop service is not set up on this server, so the photo is scanned as a single card." }),
    } as Deps;
  }

  it("falls back to the harness when the local crop service is missing", async () => {
    const seen: unknown[] = [];
    const harnessScan: HarnessScan = async (image, mediaType, opts) => {
      seen.push([image.toString(), mediaType, opts]);
      return {
        sheet: true,
        skipped: 0,
        cards: [{
          index: 1,
          bbox: [0, 0, 10, 10],
          image_b64: "abcd",
          media_type: "image/jpeg",
          result: { candidate: { player_names: "Fernando Mendoza", card_number: "151", year: 2026 }, provider: "cli", model: "claude-haiku-5-5" },
        }],
      };
    };
    const { status, json } = await handleSheet(baseBody, depsWith(harnessScan, {}));
    assert.equal(status, 200);
    const sheet = json as SheetScanResult;
    assert.equal(sheet.sheet, true);
    const first = sheet.cards[0] as Extract<SheetScanResult["cards"][number], { result: unknown }>;
    assert.equal(first.result?.candidate.player_names, "Fernando Mendoza");
    const passed = seen[0] as [string, string, Record<string, unknown>];
    assert.equal(passed[2].hint, "2026 Topps Chrome");   // the hint travels for the checklist
    // no mode is pinned: the harness default (auto) locates and crops the cards
    assert.equal(passed[2].mode, undefined);
  });

  it("still answers unavailable when no harness is configured", async () => {
    const { status, json } = await handleSheet(baseBody, depsWith(undefined, {}));
    assert.equal(status, 503);
    assert.equal((json as { unavailable?: true }).unavailable, true);
  });

  it("answers a harness failure as a plain 502 - no single-card fallback", async () => {
    const harnessScan: HarnessScan = async () => {
      throw new Error("connection refused");
    };
    const { status, json } = await handleSheet(baseBody, depsWith(harnessScan, {}));
    assert.equal(status, 502);
    assert.equal((json as { unavailable?: true }).unavailable, undefined);
    assert.match((json as { error: string }).error, /harness reader failed/);
  });

  it("does not fall back on a failed or timed-out split", async () => {
    let called = 0;
    const harnessScan: HarnessScan = async () => { called++; return { sheet: true, skipped: 0, cards: [] }; };
    const deps: ScanDeps = {
      ...depsWith(harnessScan, {}),
      splitSheet: (async () => ({ ok: false, reason: "timeout", message: "too slow" })) as ScanDeps["splitSheet"],
    };
    const { status, json } = await handleSheet(baseBody, deps);
    assert.equal(status, 502);
    assert.equal(called, 0);
    assert.match((json as { error: string }).error, /splitter failed/);
  });

  it("env-built fallback: no vars -> a plain not-set error", async () => {
    const fn = harnessScanFromEnv({}, fetch);
    let threw = "";
    try { await fn(Buffer.from("x"), "image/jpeg"); } catch (e) { threw = (e as Error).message; }
    assert.match(threw, /not set/);
  });

  it("fires the harness fallback from process.env when no deps.env is passed", async () => {
    // production shape: the route injects no deps.env - the real variables live in process.env
    const calls: unknown[] = [];
    const harnessScan: HarnessScan = async (_image, _mediaType, opts) => {
      calls.push(opts);
      return { sheet: true, skipped: 0, cards: [{ index: 1, image_b64: "abcd", media_type: "image/jpeg", result: { candidate: { player_names: "Fernando Mendoza" }, provider: "cli", model: "m" } }] };
    };
    const saved = process.env.HARNESS_SCAN_URL;
    process.env.HARNESS_SCAN_URL = "https://harness.example/mcp";
    try {
      const { status } = await handleSheet(baseBody, depsWith(harnessScan, undefined));
      assert.equal(status, 200);
      assert.equal(calls.length, 1);
    } finally {
      if (saved === undefined) delete process.env.HARNESS_SCAN_URL; else process.env.HARNESS_SCAN_URL = saved;
    }
  });

  it("env-built fallback: SSE envelope, isError carries the plain cause", async () => {
    const saved = { url: process.env.HARNESS_SCAN_URL, tok: process.env.NFL_MCP_TOKEN };
    process.env.HARNESS_SCAN_URL = "https://harness.example/mcp";
    process.env.NFL_MCP_TOKEN = "tok";
    try {
      const fetches: { url: string; init?: RequestInit }[] = [];
      const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
        fetches.push({ url: String(url), init });
        const body = JSON.parse(String(init?.body));
        assert.equal(body.params.name, "scan_sheet");
        assert.equal(body.params.arguments.mode, "photo");
        return new Response(
          'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"the Claude CLI could not read that photo"}],"isError":true}}\n\n',
          { status: 200, headers: { "content-type": "text/event-stream" } });
      }) as typeof fetch;
      const fn = harnessScanFromEnv({ HARNESS_SCAN_URL: "https://harness.example/mcp", NFL_MCP_TOKEN: "tok" }, fakeFetch);
      await assert.rejects(fn(Buffer.from("x"), "image/jpeg", { mode: "photo" }), /could not read that photo/);
      const auth = (fetches[0].init?.headers as Record<string, string>).authorization;
      assert.equal(auth, "Bearer tok");
    } finally {
      if (saved.url === undefined) delete process.env.HARNESS_SCAN_URL; else process.env.HARNESS_SCAN_URL = saved.url;
      if (saved.tok === undefined) delete process.env.NFL_MCP_TOKEN; else process.env.NFL_MCP_TOKEN = saved.tok;
    }
  });
});

describe("C013: reader failures are visible", () => {
  const rpc = (inner: unknown) => async () =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(inner) }] } }), { status: 200 });
  const env = { HARNESS_SCAN_URL: "http://harness.invalid/mcp", NFL_MCP_TOKEN: "t" };

  it("a whole-batch failure names the shared cause and the retry count, once", async () => {
    const scan = harnessScanFromEnv(env, rpc({
      provider: "cli", note: "crops 2/2",
      batch_failure: { crops: 2, cause: "claude exited 1: OAuth session expired", retries: 1 },
      cards: [1, 2].map((index) => ({ index, error: "reader failed: claude exited 1: OAuth session expired" })),
    }) as unknown as typeof fetch);
    const out = await scan(Buffer.from("x"), "image/jpeg");
    assert.match(out.note ?? "", /failed on all 2 crops/);
    assert.match(out.note ?? "", /OAuth session expired/);
    assert.match(out.note ?? "", /retried 1 time per crop/);
    assert.match((out.cards[0] as { error: string }).error, /^reader failed: claude exited 1/);
  });

  it("a partial failure keeps the per-card cause and the harness note", async () => {
    const scan = harnessScanFromEnv(env, rpc({
      provider: "cli", note: "crops 2/2",
      cards: [{ index: 1, error: "reader failed: boom" }, { index: 2, candidate: { player_names: "A B" } }],
    }) as unknown as typeof fetch);
    const out = await scan(Buffer.from("x"), "image/jpeg");
    assert.equal(out.note, "crops 2/2");
    assert.equal((out.cards[0] as { error: string }).error, "reader failed: boom");
  });
});

describe("geometry replies ride through the seam (WP3/WP4)", () => {
  const rpc = (inner: unknown) => async () =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(inner) }] } }), { status: 200 });
  const env = { HARNESS_SCAN_URL: "http://harness.invalid/mcp", NFL_MCP_TOKEN: "t" };

  it("a geometry card keeps its measured box and never becomes an error row", async () => {
    // regression 2026-12-14: the seam turned every geometry card (no candidate)
    // into an error row and dropped the box, so the page's pair_sheets path
    // (which gates on cards[0].box) never fired - fronts/backs stayed separate
    // and no measured rotation ever ran.
    const box = { cx: 100, cy: 200, w: 300, h: 400, angle: -5, score: 8.02 };
    const scan = harnessScanFromEnv(env, rpc({
      mode: "geometry", dpi: 600, width: 2089, height: 2882,
      cards: [{ index: 1, box, words: [["a"]], chars: [3, 2, 1, 4], ocr_deep: { turns: 2, sure: true }, flags: [], image_b64: "crop" }],
    }) as unknown as typeof fetch);
    const out = await scan(Buffer.from("x"), "image/jpeg");
    const card = out.cards[0] as { box?: unknown; geometry?: boolean; error?: string; image_b64?: string };
    assert.equal(card.error, undefined, "a geometry card must not be an error row");
    assert.deepEqual(card.box, box);
    assert.equal(card.geometry, true);
    assert.equal(card.image_b64, "crop");
    // pair_sheets needs the work copy's dpi + shape on the sheet reply
    assert.equal(out.dpi, 600);
    assert.equal(out.width, 2089);
    assert.equal(out.height, 2882);
    assert.equal(out.mode, "geometry");
  });

  it("a model card with a box AND a candidate still reads as a result row", async () => {
    const scan = harnessScanFromEnv(env, rpc({
      provider: "cli", model: "m",
      cards: [{ index: 1, box: { cx: 1, cy: 1, w: 2, h: 3, angle: 0, score: 1 }, candidate: { player_names: "A B" } }],
    }) as unknown as typeof fetch);
    const out = await scan(Buffer.from("x"), "image/jpeg");
    const card = out.cards[0] as { result?: { candidate: { player_names: string } } };
    assert.equal(card.result?.candidate.player_names, "A B");
  });
});

describe("the read_pair route leg (WP6)", () => {
  const deps = (harnessReadPair?: ScanDeps["harnessReadPair"], env: Record<string, string | undefined> = {}): Deps => ({
    getUser: async () => "user-1",
    harnessReadPair,
    env,
  } as Deps);
  const body = (front = "f", back = "b") => ({ read_pair: { front_b64: front, back_b64: back } });

  it("a failed back read reaches the client VERBATIM and never as 'unavailable'", async () => {
    // the owner's message 'the model did not return a readable answer for that
    // card' rides the read_pair reply (candidate: null + the harness error).
    // It must survive verbatim - and it must NOT carry the unavailable flag:
    // that flag licenses the client's one-card fallback, which would scan a
    // six-card sheet through the single-card prompt into one hallucinated row.
    const rp = async () => ({ candidate: null, error: "the model did not return a readable answer for that card", front_read: null });
    const { status, json } = await handleScan(`Bearer t`, async () => body(), deps(rp as never));
    assert.equal(status, 200);
    const r = json as { candidate?: unknown; error: string; unavailable?: true };
    assert.equal(r.error, "the model did not return a readable answer for that card");
    assert.equal(r.candidate, null);
    assert.equal(r.unavailable, undefined, "a reader failure must not license the single-card fallback");
  });

  it("a transport failure names the cause as a plain 502", async () => {
    const rp = async () => { throw new Error("harness answered 500"); };
    const { status, json } = await handleScan(`Bearer t`, async () => body(), deps(rp as never));
    assert.equal(status, 502);
    assert.match((json as { error: string }).error, /harness answered 500/);
  });

  it("not configured stays a 503 WITH the unavailable flag", async () => {
    const { status, json } = await handleScan(`Bearer t`, async () => body(), deps(undefined, {}));
    assert.equal(status, 503);
    assert.equal((json as { unavailable?: true }).unavailable, true);
  });

  it("missing crop images are a 400", async () => {
    const { status } = await handleScan(`Bearer t`, async () => ({ read_pair: { front_b64: "f", back_b64: "" } }), deps(async () => ({}) as never));
    assert.equal(status, 400);
  });
});
