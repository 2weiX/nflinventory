// Photo scan (S15). POST multipart (file, hint?) or JSON { image_b64, media_type, hint? } -> { candidate, provider, model }.
// With sheet:true the photo is split into cards first (lib/sheetSplit); the reply is { sheet, cards: [{ bbox, result | error }] }.
// Never writes to the database; the review UI saves a confirmed card through the normal add-card path.
// The client downscales before upload (Anthropic caps an image at 5 MB; lib/cardScan rejects bigger ones).
// Signed in first (401), then the body is read and 20 scans a minute per user are allowed (429); job status polls have their own window.

import { createClient } from "@supabase/supabase-js";
import { scanRequest } from "@/lib/scanHandler";

export const maxDuration = 300; // sheet mode reads up to 12 crops

export async function POST(req: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return Response.json({ error: "Not signed in." }, { status: 401 });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { status, json } = await scanRequest(req, db);
  return Response.json(json, { status });
}
