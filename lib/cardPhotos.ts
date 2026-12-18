/** Resolve the photo store base: the public var if set, else the server-side PHOTO_BASE_URL. Trailing slashes are
 * dropped; empty when neither is set. */
export function resolvePhotoBase(publicBase: string | null | undefined, serverBase: string | null | undefined): string {
  return (publicBase || serverBase || "").trim().replace(/\/+$/, "");
}

/** The two photo URLs of a scanned card in the harness photo store: `<base>/<user>/<card>/front.jpg` and `back.jpg`.
 * Same layout as photoUrls in lib/ebayDraft.ts. Null when any part is missing, so the page shows its placeholders. */
export function cardPhotoUrls(photoBase: string | null | undefined, userId: string | null | undefined, cardId: string | null | undefined): { front: string; back: string } | null {
  const base = (photoBase ?? "").trim().replace(/\/+$/, "");
  if (!base || !userId || !cardId) return null;
  const dir = `${base}/${encodeURIComponent(userId)}/${encodeURIComponent(cardId)}`;
  return { front: `${dir}/front.jpg`, back: `${dir}/back.jpg` };
}
