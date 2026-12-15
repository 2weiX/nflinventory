// Mass actions: the database side. Each card is written on its own with the stale-row guard (the write only
// lands if updated_at is still what this view loaded), so one failure or a concurrent edit never takes the
// rest of the batch down and never overwrites someone else's change.

import type { SupabaseClient } from "@supabase/supabase-js";
import { cardLabel, type BulkCard, type EditItem, type Guards, type Outcome, type SaleItem } from "./massActions.ts";
import { ACTIVE_LISTING_STATUSES } from "./lotGuard.ts";
import type { Channel } from "./types.ts";

type Db = Pick<SupabaseClient, "from">;
const CHUNK = 100;

const chunks = <T,>(xs: readonly T[]): T[][] => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));
const done = (c: BulkCard): Outcome => ({ id: c.id, label: cardLabel(c), result: "done" });
const stale = (c: BulkCard): Outcome => ({ id: c.id, label: cardLabel(c), result: "skipped", reason: "stale" });
const failed = (c: BulkCard, detail: string): Outcome => ({ id: c.id, label: cardLabel(c), result: "failed", detail });

/** Fresh lot / draft / sale facts for these cards. A lookup error throws: no guess is better than a wrong guard. */
export async function loadGuards(db: Db, cards: readonly BulkCard[]): Promise<Guards> {
  const liveLotIds = new Set<string>();
  const draftCardIds = new Set<string>();
  const saleCardIds = new Set<string>();
  const lotIds = [...new Set(cards.map((c) => c.lot_id).filter((l): l is string => !!l))];
  for (const part of chunks(lotIds)) {
    const { data, error } = await db.from("lots").select("id,status").in("id", part);
    if (error) throw new Error(`Could not check the lots: ${error.message}`);
    for (const l of (data ?? []) as { id: string; status: string }[]) if (l.status === "draft" || l.status === "listed") liveLotIds.add(l.id);
  }
  for (const part of chunks(cards.map((c) => c.id))) {
    const [listings, sales] = await Promise.all([
      db.from("listings").select("card_id,status").in("card_id", part),
      db.from("sales").select("card_id").in("card_id", part),
    ]);
    if (listings.error) throw new Error(`Could not check the eBay drafts: ${listings.error.message}`);
    if (sales.error) throw new Error(`Could not check the sales: ${sales.error.message}`);
    for (const l of (listings.data ?? []) as { card_id: string; status: string | null }[]) {
      if (l.status !== null && ACTIVE_LISTING_STATUSES.includes(l.status)) draftCardIds.add(l.card_id);
    }
    for (const s of (sales.data ?? []) as { card_id: string }[]) saleCardIds.add(s.card_id);
  }
  return { liveLotIds, draftCardIds, saleCardIds };
}

export async function runDelete(db: Db, cards: readonly BulkCard[]): Promise<Outcome[]> {
  const out: Outcome[] = [];
  for (const c of cards) {
    const { data, error } = await db.from("cards").delete().eq("id", c.id).eq("updated_at", c.updated_at).select("id");
    out.push(error ? failed(c, error.message) : (data ?? []).length ? done(c) : stale(c));
  }
  return out;
}

export async function runEdit(db: Db, items: readonly EditItem[]): Promise<Outcome[]> {
  const out: Outcome[] = [];
  for (const { card: c, patch } of items) {
    const { data, error } = await db.from("cards").update(patch).eq("id", c.id).eq("updated_at", c.updated_at).select("id");
    out.push(error ? failed(c, error.message) : (data ?? []).length ? done(c) : stale(c));
  }
  return out;
}

/** Sale first, then the status flip under the stale guard; a sale whose card did not flip is rolled back. */
export async function runMarkSold(db: Db, items: readonly SaleItem[], sale: { channel: Channel; date: string }): Promise<Outcome[]> {
  const out: Outcome[] = [];
  for (const { card: c, saleCents } of items) {
    let saleId: string | null = null;
    if (saleCents !== null) {
      const ins = await db.from("sales").insert({ card_id: c.id, channel: sale.channel, sold_at: sale.date, price_cents: saleCents, fees_cents: 0, shipping_cents: 0 }).select("id").single();
      if (ins.error) { out.push(failed(c, ins.error.message)); continue; }
      saleId = (ins.data as { id: string }).id;
    }
    const { data, error } = await db.from("cards").update({ status: "sold" }).eq("id", c.id).eq("updated_at", c.updated_at).select("id");
    if (error || !(data ?? []).length) {
      let rollback = "";
      if (saleId) {
        const del = await db.from("sales").delete().eq("id", saleId);
        if (del.error) rollback = ` The sale record just created could not be removed (${del.error.message}); delete it on the card page.`;
      }
      out.push(error ? failed(c, error.message + rollback) : rollback ? failed(c, `changed meanwhile.${rollback}`) : stale(c));
      continue;
    }
    out.push(done(c));
  }
  return out;
}
