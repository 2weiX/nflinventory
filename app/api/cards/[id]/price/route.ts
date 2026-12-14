// POST /api/cards/[id]/price: the card page's "Update price" button. Calls the
// harness nfl-mcp comps_refresh for THIS one card with overwrite=true (the owner's
// explicit click), so the fetched eBay median replaces the stored comp and lands
// in the value history. The harness sets the RLS claim itself; the caller must be
// signed in and may only touch a card RLS lets it see (the harness answers
// "card not found" otherwise).
import { callHarnessTool } from "@/lib/scanHandler";
import { json, userFromRequest } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";
export const maxDuration = 120; // one Browse API page plus the token mint

type Reply = {
  filled?: { card?: string; comp_cents?: number; estimate_cents?: number; overwrote?: number | null; n?: number }[];
  no_results?: { card?: string; query?: string; n?: number }[];
  note?: string;
  error?: string;
};

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await userFromRequest(_req);
  if (!user) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "card_id must be a card uuid." }, 400);

  try {
    const r = (await callHarnessTool(process.env, fetch, "comps_refresh", {
      card_id: id,
      overwrite: true,
    })) as Reply;
    if (r.error) return json({ error: r.error }, 502);
    const filled = r.filled?.[0];
    if (!filled) {
      const miss = r.no_results?.[0];
      return json({ error: miss ? `eBay returned no asking prices for "${miss.query}".` : "The harness did not fill this card." }, 404);
    }
    return json({
      ok: true,
      comp_cents: filled.comp_cents ?? null,
      overwrote: filled.overwrote ?? null,
      n: filled.n ?? 0,
      note: r.note,
    });
  } catch (e) {
    return json({ error: `The harness price refresh failed: ${e instanceof Error ? e.message : String(e)}` }, 502);
  }
}
