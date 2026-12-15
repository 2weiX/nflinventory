// Test plumbing for the route handlers (not shipped, not a test itself): lets `node --test` import
// app/api/**/route.ts files, which use the "@/..." path alias, and fakes the network they talk to.

import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let registered = false;
/** Imports a route module after teaching node the "@/" alias. Set process.env BEFORE calling: some routes read it at load. */
export async function loadRoute<T = Record<string, (req: Request, ctx?: never) => Promise<Response>>>(path: string): Promise<T> {
  if (!registered) {
    const hooks = `
      import { statSync } from "node:fs";
      const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
      export async function resolve(specifier, context, next) {
        if (specifier.startsWith("@/")) {
          const base = ${JSON.stringify(ROOT)} + specifier.slice(2);
          const hit = ["", ".ts", ".tsx"].map((ext) => base + ext).find(isFile);
          if (hit) return next("file://" + hit, context);
        }
        // next's package has no "exports" map for server: node needs the extension the bundler would add
        if (/^next\\/[a-z/-]+$/.test(specifier)) return next(specifier + ".js", context);
        return next(specifier, context);
      }`;
    register(`data:text/javascript,${encodeURIComponent(hooks)}`, import.meta.url);
    registered = true;
  }
  // a "?tag" suffix imports a second, independent copy of the module (it reads process.env at load)
  const [file, tag] = path.split("?");
  return (await import(pathToFileURL(ROOT + file).href + (tag ? `?${tag}` : ""))) as T;
}

export type Handler = (url: URL, init: RequestInit | undefined, body: unknown) => Response | Promise<Response> | undefined;

/**
 * Replaces global fetch for one test. Handlers are tried in order; the first that returns a Response wins.
 * An unhandled call fails the test loudly instead of reaching the real network.
 */
export function stubFetch(...handlers: Handler[]) {
  const real = globalThis.fetch;
  const calls: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    let body: unknown = init?.body ?? null;
    if (typeof body === "string") try { body = JSON.parse(body); } catch { /* form body */ }
    calls.push({ url: url.href, method, body });
    for (const h of handlers) {
      const r = await h(url, init, body);
      if (r) return r;
    }
    throw new Error(`unexpected fetch ${method} ${url.href}`);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

export const SB = "https://sb.test";
export const SB_ENV = { NEXT_PUBLIC_SUPABASE_URL: SB, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" };
export function useEnv(vars: Record<string, string>) {
  Object.assign(process.env, vars);
}

/** Supabase auth: this token belongs to user U1, anything else is rejected. */
export const authHandler: Handler = (url, init) => {
  if (url.origin !== SB || url.pathname !== "/auth/v1/user") return undefined;
  const auth = new Headers(init?.headers).get("authorization");
  return auth === "Bearer good-token"
    ? Response.json({ id: "U1", aud: "authenticated", email: "u@x.test" })
    : Response.json({ message: "invalid JWT" }, { status: 401 });
};

export const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

type RestReply = Response | undefined;
type RestTable = unknown[] | ((method: string, url: URL, body: unknown, init?: RequestInit) => RestReply);

/**
 * A tiny PostgREST: GET answers the table's rows (a single object for .single()/.maybeSingle(), 406 when empty
 * and a single object was asked for), POST echoes what was inserted, PATCH/DELETE answer 204. Filters are NOT
 * applied: give each test the rows its query should see. A function value takes over the whole table.
 */
export function rest(tables: Record<string, RestTable>): Handler {
  return (url, init, body) => {
    const m = url.pathname.match(/^\/rest\/v1\/([a-z_]+)$/);
    if (url.origin !== SB || !m) return undefined;
    const t = tables[m[1]];
    const method = (init?.method ?? "GET").toUpperCase();
    if (typeof t === "function") return t(method, url, body, init);
    const headers = new Headers(init?.headers);
    const wantsRows = (headers.get("prefer") ?? "").includes("return=representation");
    if (method === "GET") {
      const rows = t ?? [];
      if ((headers.get("accept") ?? "").includes("vnd.pgrst.object")) {
        return rows.length === 1
          ? Response.json(rows[0])
          : Response.json({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${rows.length} rows` }, { status: 406 });
      }
      return Response.json(rows, { headers: { "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` } });
    }
    if (method === "POST") {
      const inserted = (Array.isArray(body) ? body : [body]).map((r, i) => ({ id: `new-${i + 1}`, ...(r as object) }));
      if (!wantsRows) return new Response(null, { status: 201 });
      return (headers.get("accept") ?? "").includes("vnd.pgrst.object") ? Response.json(inserted[0], { status: 201 }) : Response.json(inserted, { status: 201 });
    }
    return wantsRows ? Response.json(t ?? []) : new Response(null, { status: 204 });
  };
}

export const pgError = (message: string, status = 400, code = "XX000") => Response.json({ code, message, details: null, hint: null }, { status });
