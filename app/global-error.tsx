"use client";

// Root-level boundary: an error thrown in the layout itself (AuthGate, the
// header) is NOT caught by app/error.tsx - only this global boundary is.
// Without it such an error leaves the DOM as static HTML: everything visible,
// nothing clickable - the "dead menu" failure mode.

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "ui-sans-serif, system-ui", padding: "2rem", maxWidth: "36rem", margin: "0 auto" }}>
        <h1 style={{ fontSize: "1.1rem", fontWeight: 600 }}>The app shell hit an error</h1>
        <p style={{ fontSize: "0.9rem", color: "#525252", marginTop: "0.5rem" }}>
          {String(error?.message || "Unknown error")}
        </p>
        <p style={{ fontSize: "0.85rem", color: "#737373" }}>
          This came from the layout, not a page. A reload usually restores it; if the same text comes back, report it.
        </p>
        <button
          onClick={reset}
          style={{ marginTop: "1rem", padding: "0.5rem 1rem", background: "#18181b", color: "white", borderRadius: 6, border: "none" }}
        >
          Reload
        </button>
        {error?.digest && <p style={{ fontSize: "0.7rem", color: "#a1a1aa", marginTop: "1rem" }}>ref {error.digest}</p>}
      </body>
    </html>
  );
}
