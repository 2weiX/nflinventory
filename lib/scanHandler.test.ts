

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleSheet, harnessScanFromEnv, type HarnessScan, type ScanDeps, type ScanReply, type SheetScanResult } from "./scanHandler.ts";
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
