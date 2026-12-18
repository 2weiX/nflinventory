"use client";
// S27o: one signed photo token per page load, refreshed a minute before it expires. null until it arrives.

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

export function usePhotoToken(): string | null {
  const [pt, setPt] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dead = false;
    const load = async () => {
      let wait = 30_000;
      try {
        const token = (await supabase.auth.getSession()).data.session?.access_token;
        if (token) {
          const res = await fetch("/api/photo-token", { method: "POST", headers: { authorization: `Bearer ${token}` } });
          if (res.ok) {
            const j = (await res.json()) as { pt: string; exp: number };
            if (!dead) setPt(j.pt);
            wait = Math.max(10_000, j.exp - Date.now() - 60_000);
          }
        }
      } catch { /* retry later */ }
      if (!dead) timer = setTimeout(load, wait);
    };
    void load();
    return () => { dead = true; if (timer) clearTimeout(timer); };
  }, []);
  return pt;
}
