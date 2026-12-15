// Sliding-window limiter, in memory (per server instance: a cost guard, not a security boundary).
// Keys with no hit left in the window are dropped, so the map cannot grow with the number of users seen.

export type Limiter = {
  /** True (and records nothing) when `key` is over the limit; otherwise records a hit and returns false. */
  limited: (key: string, now: number) => boolean;
  size: () => number;
};

export function createLimiter(limit: number, windowMs: number, sweepEvery = 256): Limiter {
  const hits = new Map<string, number[]>();
  let calls = 0;
  const sweep = (now: number) => {
    for (const [k, ts] of hits) if (!ts.length || now - ts[ts.length - 1] >= windowMs) hits.delete(k);
  };
  return {
    limited(key, now) {
      if (++calls % sweepEvery === 0) sweep(now);
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return true;
      }
      recent.push(now);
      hits.set(key, recent);
      return false;
    },
    size: () => hits.size,
  };
}

/** A limiter whose count may live elsewhere (a database): same contract as `Limiter.limited`, but awaited. */
export type AsyncLimiter = { limited: (key: string, now: number) => boolean | Promise<boolean> };

/**
 * Limiter backed by a shared store, so every server instance counts against the same window.
 * `take` returns true when over the limit, false when the hit was recorded, and throws or returns null when the
 * store cannot be reached - then this instance's own in-memory limiter decides (a weaker guard, never an outage).
 */
export function createSharedLimiter(
  take: (key: string, limit: number, windowMs: number) => Promise<boolean | null>,
  limit: number,
  windowMs: number,
): AsyncLimiter {
  const local = createLimiter(limit, windowMs);
  return {
    async limited(key, now) {
      try {
        const over = await take(key, limit, windowMs);
        if (over !== null) return over;
      } catch { /* fall through to the local count */ }
      return local.limited(key, now);
    },
  };
}
