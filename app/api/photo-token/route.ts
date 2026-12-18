// S27o: a short-lived signed token for <img src> photo requests (which cannot send a Bearer header).

import { json, userFromRequest } from "@/lib/ebayServer";
import { signPhotoToken } from "@/lib/photoToken.ts";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "Not signed in." }, 401);
  if (!process.env.EBAY_TOKEN_ENCRYPTION_KEY) return json({ error: "Not configured." }, 503);
  const now = Date.now();
  const ttl = 10 * 60_000;
  return json({ pt: signPhotoToken(user.userId, now, ttl), exp: now + ttl });
}
