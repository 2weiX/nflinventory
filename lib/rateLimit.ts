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
