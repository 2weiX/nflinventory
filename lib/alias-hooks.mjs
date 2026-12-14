// Test-only module hooks: resolve the app's "@/..." import alias (tsconfig paths) so the route handlers under
// app/api can be imported by `node --test`. Registered through lib/alias-register.mjs (see the npm test script).
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const base = root + specifier.slice(2);
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
      if (existsSync(candidate) && !candidate.endsWith("/")) {
        try {
          return nextResolve(pathToFileURL(candidate).href, context);
        } catch { /* a directory: try the next candidate */ }
      }
    }
  }
  // next ships CJS entry points without the .js extension that strict ESM resolution needs
  if (specifier === "next/server") return nextResolve("next/server.js", context);
  return nextResolve(specifier, context);
}
