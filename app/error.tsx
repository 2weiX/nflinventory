"use client";

// Page-level error boundary: a crashed or stale-chunk navigation shows a
// plain screen with a working reload instead of a silently dead app shell.
// Route-segment errors bubble here; global-error.tsx covers the root shell.

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const stale = /Failed to fetch dynamically imported module|Loading chunk \d+ failed|error loading dynamically imported module/i.test(
    String(error?.message ?? ""),
  );
  return (
    <div className="mx-auto max-w-md space-y-3 p-8 text-center">
      <h1 className="text-base font-semibold">This page stopped working</h1>
      <p className="text-sm text-zinc-600">
        {stale
          ? "The app was updated while this tab was open - a reload picks up the new version."
          : "Something on this page failed. Reloading usually fixes it."}
      </p>
      <div className="flex justify-center gap-3">
        <button className="btn-primary" onClick={() => window.location.assign(window.location.pathname)}>
          Reload
        </button>
        <button className="btn" onClick={() => window.location.assign("/")}>
          Open inventory
        </button>
      </div>
      {error?.digest && <p className="text-xs text-zinc-400">ref {error.digest}</p>}
    </div>
  );
}
