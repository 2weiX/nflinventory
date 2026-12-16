"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { isPublicPath } from "@/lib/authHash";
import { version } from "../package.json"; // single-sourced: the header can never drift from the release

const NAV = [
  { href: "/", label: "Inventory" },
  { href: "/cards/new", label: "Add card" },
  { href: "/entry", label: "Quick entry" },
  { href: "/scan", label: "Scan cards" },
  { href: "/import", label: "Import" },
  { href: "/lots", label: "Lots" },
  { href: "/boards", label: "Boards" },
  { href: "/sales", label: "Sales & profit" },
  { href: "/ebay", label: "eBay" },
];

export default function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (session === null && !isPublicPath(pathname)) router.replace("/login");
  }, [session, pathname, router]);

  if (isPublicPath(pathname)) return <>{children}</>;
  if (!session) return <div className="p-8 text-sm text-zinc-500">Loading…</div>;

  return (
    <div className="min-h-screen">
      <header className="z-10 border-b border-zinc-200 bg-white/90 backdrop-blur sm:sticky sm:top-0">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2 sm:gap-y-2 sm:py-3">
          <Link href="/" className="tap gap-1.5 font-semibold tracking-tight">🏈 NFL Inventory <span className="text-xs font-normal text-zinc-500">v{version}</span></Link>
          <nav className="order-3 flex w-full flex-wrap gap-x-1 text-sm sm:order-2 sm:w-auto sm:gap-1">
            {NAV.map((n) => {
              const active = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
              return (
                <Link key={n.href} href={n.href}
                  className={`tap rounded-md px-2.5 py-1 ${active ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100"}`}>
                  {n.label}
                </Link>
              );
            })}
          </nav>
          <button className="tap order-2 ml-auto text-sm sm:order-3 text-zinc-500 hover:text-zinc-900" onClick={() => supabase.auth.signOut()}>
            Sign out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-4 sm:py-6">{children}</main>
    </div>
  );
}
