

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
    // phone photos carry no grid: the whole-photo mode reads every card itself
    assert.equal(passed[2].mode, "photo");
  });

  it("still answers unavailable when no harness is configured", async () => {
    const { status, json } = await handleSheet(baseBody, depsWith(undefined, {}));
    assert.equal(status, 503);
    assert.equal((json as { unavailable?: true }).unavailable, true);
  });

  it("still answers unavailable when the harness call fails", async () => {
    const harnessScan: HarnessScan = async () => {
      throw new Error("connection refused");
    };
    const { status, json } = await handleSheet(baseBody, depsWith(harnessScan, {}));
    assert.equal(status, 503);
    assert.equal((json as { unavailable?: true }).unavailable, true);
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
});
