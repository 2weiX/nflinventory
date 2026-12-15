// Gate in front of the comps MCP call. The football MCP allows 20 requests a minute per token, shared by every
// user of this deployment; ?refresh=1 skips the 24 h cache, so without a gate one signed-in user can burn the lot.
// In memory (per server instance): a cost guard, not a security boundary.

import { createLimiter, type Limiter } from "./rateLimit.ts";

export const REFRESH_COOLDOWN_MS = 60_000;
export const COMPS_USER_LIMIT = 5; // MCP calls per user per minute
export const COMPS_SHARED_LIMIT = 12; // all users together: leaves headroom under the MCP's 20/min for the other tools
export const COMPS_WINDOW_MS = 60_000;

export type GateVerdict = "go" | "cooldown" | "user_limited" | "shared_limited";

export function createCompsGate(limits: { user?: Limiter; shared?: Limiter } = {}) {
  const user = limits.user ?? createLimiter(COMPS_USER_LIMIT, COMPS_WINDOW_MS);
  const shared = limits.shared ?? createLimiter(COMPS_SHARED_LIMIT, COMPS_WINDOW_MS);
  return {
    /** `cachedAt`: when this card's comps were last fetched for the same query (null = never). */
    check(userId: string, opts: { refresh: boolean; cachedAt: string | null }, now: number): GateVerdict {
      const t = opts.cachedAt ? Date.parse(opts.cachedAt) : NaN;
      // a refresh of comps fetched a moment ago answers from the cache: double clicks cost nothing
      if (opts.refresh && Number.isFinite(t) && now >= t && now - t < REFRESH_COOLDOWN_MS) return "cooldown";
      if (user.limited(userId, now)) return "user_limited";
      if (shared.limited("all", now)) return "shared_limited";
      return "go";
    },
  };
}
