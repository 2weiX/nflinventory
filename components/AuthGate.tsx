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

// The phone's thumb bar: the five things done most. The full list stays in the scrolling top nav.
const DOCK = [
  { href: "/", label: "Inventory", icon: "🗂️" },
  { href: "/scan", label: "Scan", icon: "📷" },
  { href: "/cards/new", label: "Add", icon: "➕" },
  { href: "/lots", label: "Lots", icon: "📦" },
  { href: "/sales", label: "Sales", icon: "💶" },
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

  const current = NAV.filter((n) => (n.href === "/" ? pathname === "/" : pathname.startsWith(n.href))).pop();
  const section = current?.label ?? (pathname.startsWith("/cards") ? "Card" : pathname.startsWith("/boards") ? "Boards" : "");

  return (
    <div className="min-h-screen">
      <header className="z-20 bg-brand-900 text-white shadow-md sm:sticky sm:top-0">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2 sm:gap-y-2 sm:py-2.5">
          <Link href="/" className="tap gap-2 font-bold tracking-tight">
            <span aria-hidden className="grid size-8 place-items-center rounded-lg bg-foil-400 text-base shadow-inner">🏈</span>
            NFL Inventory <span className="text-xs font-normal text-brand-200">v{version}</span>
          </Link>
          <nav aria-label="Main" className="order-3 -mx-4 flex w-[calc(100%+2rem)] gap-1 overflow-x-auto px-4 pb-1 text-sm sm:order-2 sm:mx-0 sm:w-auto sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
            {NAV.map((n) => {
              const active = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
              return (
                <Link key={n.href} href={n.href} aria-current={active ? "page" : undefined}
                  className={`tap shrink-0 rounded-lg px-3 py-1 ${active ? "bg-white/15 font-semibold text-white shadow-[inset_0_-2px_0_var(--color-foil-400)]" : "text-brand-100 hover:bg-white/10 hover:text-white"}`}>
                  {n.label}
                </Link>
              );
            })}
          </nav>
          <div className="order-2 ml-auto flex items-center gap-3 text-sm sm:order-3">
            <span className="hidden max-w-48 truncate text-xs text-brand-200 lg:inline" title={session.user.email ?? ""}>{session.user.email}</span>
            <button className="tap rounded-lg px-2 text-brand-100 hover:bg-white/10 hover:text-white" onClick={() => supabase.auth.signOut()}>
              Sign out
            </button>
          </div>
        </div>
      </header>
      <div className="border-b border-brand-100 bg-white">
        <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-1.5 text-xs text-zinc-500">
          <span className="whitespace-nowrap font-semibold text-brand-700">NFL Inventory</span>
          {section && <><span aria-hidden>›</span><span className="whitespace-nowrap font-medium text-zinc-700">{section}</span></>}
          <span className="ml-auto truncate">Signed in as {session.user.email}</span>
        </div>
      </div>
      <main className="mx-auto max-w-7xl px-4 py-4 pb-24 sm:py-6 sm:pb-6">{children}</main>
      <nav aria-label="Quick actions" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-brand-800 bg-brand-900 pb-[env(safe-area-inset-bottom)] text-white shadow-[0_-4px_12px_rgba(15,34,68,0.25)] sm:hidden">
        {DOCK.map((d) => {
          const active = d.href === "/" ? pathname === "/" : pathname.startsWith(d.href);
          return (
            <Link key={d.href} href={d.href} aria-current={active ? "page" : undefined}
              className={`flex min-h-14 flex-col items-center justify-center gap-0.5 border-t-2 text-xs ${active ? "border-foil-400 bg-white/10 font-semibold" : "border-transparent text-brand-200"}`}>
              <span aria-hidden className="text-lg leading-none">{d.icon}</span>{d.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
