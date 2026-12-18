"use client";

// Diagnostic tap: surfaces window errors and unhandled promise rejections as
// a small on-page banner, so a failure that only lives in the browser console
// is visible to the tester. Remove once the dead-menu cause is settled.

import { useEffect, useState } from "react";

let seen = 0;

export default function ErrorTap() {
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    const onErr = (e: ErrorEvent) => {
      seen += 1;
      setMsg(`JS error: ${e.message} (${e.filename?.split("/").pop() ?? ""}:${e.lineno})`);
    };
    const onRej = (e: PromiseRejectionEvent) => {
      seen += 1;
      const r = e.reason;
      setMsg(`Unhandled rejection: ${typeof r === "object" && r !== null ? (r.message ?? JSON.stringify(r).slice(0, 160)) : String(r)}`);
    };
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);

  if (!msg) return null;
  return (
    <div className="fixed bottom-20 left-3 sm:bottom-3 z-50 max-w-md rounded-md bg-red-600 p-3 text-xs text-white shadow-lg">
      <div className="flex items-start gap-2">
        <span className="flex-1 break-words">{msg}</span>
        <button className="underline" onClick={() => setMsg(null)}>×</button>
      </div>
    </div>
  );
}
