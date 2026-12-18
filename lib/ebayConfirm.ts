// S26 (C024): saving the owner's pick from the eBay candidate list. Every candidate is confirmable; one the
// catalog could not resolve is confirmed from its listing, and the card's notes say so (no new column).

import type { SupabaseClient } from "@supabase/supabase-js";

export const LISTING_NOTE_PREFIX = "ePID confirmed from an eBay listing, not from the catalog";

/** The note for a listing-confirmed ePID, dated `YYYY-MM-DD`. */
export const listingNote = (date: string) => `${LISTING_NOTE_PREFIX} - ${date}`;

/** Appends the note to existing notes without destroying them; empty notes are simply replaced. */
export function withListingNote(notes: string | null | undefined, date: string): string {
  const note = listingNote(date);
  const old = (notes ?? "").trim();
  return old ? `${old}\n${note}` : note;
}

export const todayIso = (now: Date = new Date()) => now.toISOString().slice(0, 10);

type Pick = { epid: string; title: string; unresolved?: string };
type Outcome = { ok: true } | { ok: false; message: string };

/**
 * Saves `pick` on `cardId` and its identical duplicates. Only cards still without an ePID are written, so a
 * stale grouped row can't overwrite an existing match. A resolved pick writes only the ePID and title; an
 * unresolved one also appends the listing-confirmed note to each card's own notes.
 */
export async function confirmCandidate(db: SupabaseClient, cardId: string, alsoIds: string[], pick: Pick, date = todayIso()): Promise<Outcome> {
  const ids = [...new Set([cardId, ...alsoIds])];
  const fields = { ebay_epid: pick.epid, ebay_catalog_title: pick.title };
  const fail = (m: string): Outcome => ({ ok: false, message: `Could not save the ePID: ${m}` });
  const notUpdated = () => fail("this card was not updated (it may already have a match, or was removed). Reload and try again.");
  if (!pick.unresolved) {
    const { data, error } = await db.from("cards").update(fields).in("id", ids).is("ebay_epid", null).select("id");
    if (error) return fail(error.message);
    return data?.some((r) => r.id === cardId) ? { ok: true } : notUpdated();
  }
  const { data: rows, error: readError } = await db.from("cards").select("id, notes").in("id", ids).is("ebay_epid", null);
  if (readError) return fail(readError.message);
  let saved = false;
  for (const r of rows ?? []) {
    const { data, error } = await db.from("cards").update({ ...fields, notes: withListingNote(r.notes, date) }).eq("id", r.id).is("ebay_epid", null).select("id");
    if (error) return fail(error.message);
    if (r.id === cardId && data?.length) saved = true;
  }
  return saved ? { ok: true } : notUpdated();
}
