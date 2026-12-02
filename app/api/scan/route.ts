// Photo scan (S15). POST multipart (file, hint?) or JSON { image_b64, media_type, hint? } -> { candidate, provider, model }.
// Never writes to the database; the review UI saves a confirmed card through the normal add-card path.
// The client downscales before upload (Anthropic caps an image at 5 MB; lib/cardScan rejects bigger ones).

import { createClient } from "@supabase/supabase-js";
import { handleScan } from "@/lib/scanHandler";

export const maxDuration = 60;

export async function POST(req: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return Response.json({ error: "Not signed in." }, { status: 401 });
  const db = createClient(url, key, { auth: { persistSession: false } });

  let body: { image_b64?: string; media_type?: string; hint?: string } | null = null;
  if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (file instanceof File) {
      body = { image_b64: Buffer.from(await file.arrayBuffer()).toString("base64"), media_type: file.type, hint: String(form?.get("hint") ?? "") };
    }
  } else {
    body = await req.json().catch(() => null);
  }

  const { status, json } = await handleScan(req.headers.get("authorization") ?? "", body, {
    getUser: async (token) => (await db.auth.getUser(token)).data.user?.id ?? null,
  });
  return Response.json(json, { status });
}
