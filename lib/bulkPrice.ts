import type { Card } from "./types.ts";

/** The bulk pricing pass (S27j): the cards that have neither a comp nor an estimate yet. */
export const unpricedIds = (cards: readonly Pick<Card, "id" | "comp_cents" | "estimate_cents">[]): string[] =>
  cards.filter((c) => c.comp_cents == null && c.estimate_cents == null).map((c) => c.id);

export type BulkMode = "missing" | "all";

/** Which cards a pass walks: "missing" = no comp and no estimate yet (S27j), "all" = every card, refreshing its comps (S27k). */
export const idsForMode = (cards: readonly Pick<Card, "id" | "comp_cents" | "estimate_cents">[], mode: BulkMode): string[] =>
  mode === "all" ? cards.map((c) => c.id) : unpricedIds(cards);

export const BUSY_WAIT_MS = 3000;
export const BUSY_MAX_RETRIES = 5;

export type BulkPriceResult = {
  priced: number;
  skipped: { id: string; note: string }[];
  stopped: boolean;
  /** set when the pass ended on a non-busy failure that makes going on pointless (signed out) */
  aborted?: string;
};

export type BulkPriceDeps = {
  /** POSTs the existing per-card route; `token` is the session's access token. */
  fetchFn: typeof fetch;
  token: string;
  sleep: (ms: number) => Promise<void>;
  /** polled before every card and every retry */
  shouldStop?: () => boolean;
  onProgress?: (done: number, total: number) => void;
};

/** Walks the cards one by one through POST /api/cards/{id}/price (apply=auto: price store, then eBay asks, then cc estimates). The route answers 429 when the cc-mcp gate is busy:
 * wait and retry the same card, up to BUSY_MAX_RETRIES times, then skip it with a note. Any other failure skips that
 * card (401 aborts the pass: every later card would fail the same way). */
export async function runBulkPrice(ids: readonly string[], deps: BulkPriceDeps): Promise<BulkPriceResult> {
  const { fetchFn, token, sleep, shouldStop = () => false, onProgress } = deps;
  const out: BulkPriceResult = { priced: 0, skipped: [], stopped: false };
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    onProgress?.(i, ids.length);
    let note = "";
    let ok = false;
    for (let attempt = 0; attempt <= BUSY_MAX_RETRIES; attempt++) {
      if (shouldStop()) { out.stopped = true; return out; }
      let res: Response;
      try {
        res = await fetchFn(`/api/cards/${id}/price`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ apply: "auto" }),
        });
      } catch (e) {
        note = e instanceof Error ? e.message : "network error";
        break;
      }
      if (res.ok) { ok = true; break; }
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      note = j.error ?? `HTTP ${res.status}`;
      if (res.status === 401) { out.aborted = note; return out; }
      if (res.status !== 429) break;
      if (attempt < BUSY_MAX_RETRIES) await sleep(BUSY_WAIT_MS);
      else note = `still busy after ${BUSY_MAX_RETRIES} retries`;
    }
    if (ok) out.priced++;
    else out.skipped.push({ id, note });
  }
  onProgress?.(ids.length, ids.length);
  return out;
}
