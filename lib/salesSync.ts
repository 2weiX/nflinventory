// eBay sales sync (feature A): the testable core of POST /api/ebay/sales-sync. Calls the harness
// nfl-mcp tool `ebay_import_sales` (same URL and token as the scan) and normalizes its reply.
// Money from the harness is dollars (tool convention); the page shows it as given.

import { harnessMcpUrl } from "./harnessUrl.ts";

export type SyncLine = { item_id: string; title: string; price: number; sold_at: string; reason?: string; card_id?: string };
export type SyncResult = {
  dryRun: boolean;
  counts: { updated: number; created: number; already_imported: number; review: number; skipped: number };
  review: SyncLine[];
  created: SyncLine[];
  updated: SyncLine[];
  earliestSoldAt: string | null;
  latestSoldAt: string | null;
};

const lines = (v: unknown): SyncLine[] =>
  (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object").map((x) => ({
    item_id: String(x.item_id ?? ""), title: String(x.title ?? ""), price: Number(x.price ?? 0), sold_at: String(x.sold_at ?? ""),
    ...(typeof x.reason === "string" ? { reason: x.reason } : {}),
    ...(typeof x.card_id === "string" ? { card_id: x.card_id } : {}),
  }));

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Parse the tool's JSON reply. Throws a readable Error for an error reply or an unreadable shape. */
export function parseSyncReply(raw: unknown): SyncResult {
  if (!raw || typeof raw !== "object") throw new Error("The harness returned an unreadable reply.");
  const r = raw as Record<string, unknown>;
  if (typeof r.error === "string" && r.error) throw new Error(r.error);
  // a reply that does not say whether it wrote anything is never treated as a dry run
  if (typeof r.dry_run !== "boolean") throw new Error("The harness reply did not say whether this was a dry run, so nothing is assumed. Try again.");
  const c = (r.counts && typeof r.counts === "object" ? r.counts : {}) as Record<string, unknown>;
  return {
    dryRun: r.dry_run,
    counts: { updated: num(c.updated), created: num(c.created), already_imported: num(c.already_imported), review: num(c.review), skipped: num(c.skipped) },
    review: lines(r.review), created: lines(r.created), updated: lines(r.updated),
    earliestSoldAt: typeof r.earliest_sold_at === "string" ? r.earliest_sold_at : null,
    latestSoldAt: typeof r.latest_sold_at === "string" ? r.latest_sold_at : null,
  };
}

const REQUEST_ID = 1;

export type SyncDeps = { env: Record<string, string | undefined>; seller: string; fetch?: typeof fetch };

/** Runs the harness tool. `dryRun` previews without writing. */
export async function runSalesSync(dryRun: boolean, deps: SyncDeps): Promise<SyncResult> {
  const url = deps.env.HARNESS_SCAN_URL;
  const token = deps.env.NFL_MCP_TOKEN;
  if (!url || !token) throw new Error("HARNESS_SCAN_URL or NFL_MCP_TOKEN is not set");
  if (!deps.seller) throw new Error("No eBay seller is connected.");
  const f = deps.fetch ?? fetch;
  const res = await f(harnessMcpUrl(url), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: REQUEST_ID, method: "tools/call",
      params: { name: "ebay_import_sales", arguments: { dry_run: dryRun, seller: deps.seller } } }),
    cache: "no-store",
    signal: AbortSignal.timeout(55_000),
  });
  if (!res.ok) throw new Error(`The harness answered ${res.status}.`);
  const text = await res.text();
  // the reply is JSON either raw or as an SSE stream that may carry progress events first:
  // take the LAST data: line that is the JSON-RPC reply to OUR request (same id, result or error)
  let payload = text.trimStart().startsWith("{") ? text : "";
  if (!payload) {
    for (const l of text.split("\n")) {
      if (!l.startsWith("data:")) continue;
      try {
        const m = JSON.parse(l.slice(5));
        if (m && typeof m === "object" && m.id === REQUEST_ID && (m.result || m.error)) payload = l.slice(5);
      } catch { /* not JSON - keep scanning */ }
    }
  }
  let rpc: { error?: { message?: string }; result?: { isError?: boolean; content?: { text?: string }[] } };
  try { rpc = JSON.parse(payload); } catch { throw new Error("The harness returned an unreadable reply."); }
  if (rpc.error) throw new Error(String(rpc.error.message ?? "harness error"));
  const body = rpc.result?.content?.[0]?.text;
  if (rpc.result?.isError) throw new Error(String(body ?? "harness error"));
  try { return parseSyncReply(JSON.parse(body ?? "")); } catch (e) {
    if (e instanceof SyntaxError) throw new Error("The harness returned an unreadable reply.");
    throw e;
  }
}
