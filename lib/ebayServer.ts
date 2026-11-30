// Shared route plumbing for the eBay endpoints (server-only): who is calling, as whom the DB runs.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The caller's Supabase client (publishable key + their access token, so RLS applies), or null. */
export async function userFromRequest(req: Request): Promise<{ db: SupabaseClient; userId: string; token: string } | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!url || !key || !token) return null;
  return userFromToken(token);
}

export async function userFromToken(token: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  const db = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.auth.getUser(token);
  return error || !data.user ? null : { db, userId: data.user.id, token };
}
