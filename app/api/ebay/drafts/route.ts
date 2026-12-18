// S22: GET lists the signed-in user's local eBay draft rows with the card each one is for. Read-only, DB only:
// never calls eBay (dead drafts are reconciled by /api/ebay/draft/refresh, not here).

import { deleteOwnDraft, DraftError, updateDraft } from "@/lib/ebayDraft";
import { json, userFromRequest } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // lib/ebayDraft.ts cuts its own eBay calls off at 50 s

const STATUS = { not_configured: 503, not_connected: 409, not_found: 404, no_price: 422, no_grade: 422, ebay_error: 502, save_failed: 500, in_lot: 409 } as const;

const CARD = "player_names, card_number, parallel, set_name, year";
// the embed MUST be disambiguated: 0014 added listings_card_owner_fkey next to listings_card_id_fkey, so a bare
// `cards(...)` answers PostgREST 300 Multiple Choices (PGRST201) - the owner saw "Could not read your drafts" (board #95).

type Row = { id: string; external_id: string | null; title: string | null; price_cents: number | null; created_at: string; card_id: string; cards: unknown };

export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  // PostgREST caps one response (1000 rows): walk the pages so no draft is silently left out.
  const PAGE = 1000;
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await user.db
      .from("listings")
      .select(`id, external_id, title, price_cents, created_at, card_id, cards!listings_card_id_fkey(${CARD})`)
      .eq("user_id", user.userId).eq("channel", "ebay").eq("status", "draft")
      .order("created_at", { ascending: false }).order("id")
      .range(from, from + PAGE - 1);
    if (error) return json({ error: "read_failed", message: "Could not read the drafts." }, 500);
    const page = (data ?? []) as unknown as Row[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  const drafts = rows.map((r) => {
    const c = (Array.isArray(r.cards) ? r.cards[0] : r.cards) as Record<string, unknown> | null | undefined;
    return {
      id: r.id, external_id: r.external_id, title: r.title, price_cents: r.price_cents, created_at: r.created_at, card_id: r.card_id,
      card: c ? { player_names: c.player_names ?? null, card_number: c.card_number ?? null, parallel: c.parallel ?? null, set_name: c.set_name ?? null, year: c.year ?? null } : null,
    };
  });
  return json({ drafts });
}

// S27: manage a draft. Both act only on the signed-in user's own eBay draft listing; neither ever publishes.

/** PATCH { id, price_cents?, title? }: push the change to the unpublished eBay offer, then save it here. price_cents is euro cents. */
export async function PATCH(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const body = (await req.json().catch(() => null)) as { id?: unknown; price_cents?: unknown; title?: unknown } | null;
  if (typeof body?.id !== "string" || !body.id) return json({ error: "bad_request", message: "id is required." }, 400);
  if (body.price_cents !== undefined && typeof body.price_cents !== "number") return json({ error: "bad_request", message: "price_cents must be a number." }, 400);
  if (body.title !== undefined && typeof body.title !== "string") return json({ error: "bad_request", message: "title must be text." }, 400);
  try {
    const result = await updateDraft(body.id, user.userId, { price_cents: body.price_cents as number | undefined, title: body.title as string | undefined }, { db: user.db, env: process.env });
    return json({ ok: true, ...result });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong editing the draft." }, 500);
  }
}

/** DELETE ?id=<listing id>: delete the eBay offer (or prove it gone), then the local row. A published offer is refused. */
export async function DELETE(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return json({ error: "bad_request", message: "id is required." }, 400);
  try {
    const result = await deleteOwnDraft(id, user.userId, { db: user.db, env: process.env });
    return json({ ok: true, ...result });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong deleting the draft." }, 500);
  }
}
