// S22: GET /api/ebay/drafts (real route, Supabase faked at the network edge) and the "Your drafts" section.
import { afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ReactNode } from "react";
import { authHandler, loadRoute, pgError, rest, SB_ENV, stubFetch, useEnv } from "./routeHarness.ts";

type Route = Record<string, (req: Request) => Promise<Response>>;
type View = typeof import("../app/ebay/EbayDrafts.ts");
let route: Route, view: View;
let net: ReturnType<typeof stubFetch> | undefined;
before(async () => {
  useEnv(SB_ENV);
  route = await loadRoute<Route>("app/api/ebay/drafts/route.ts");
  view = await loadRoute<View>("app/ebay/EbayDrafts.ts");
});
afterEach(() => { net?.restore(); net = undefined; });

const ROW = {
  id: "L1", external_id: "OFFER-123", title: "2026 Topps Chrome Caleb Williams", price_cents: 1250, created_at: "2026-12-10T09:00:00Z", card_id: "C1",
  cards: { player_names: "Caleb Williams", card_number: "35", parallel: "Gold Wave Refractor", set_name: "Chrome", year: 2026 },
};
const get = (token = "good-token") => new Request("https://app.test/api/ebay/drafts", { headers: { authorization: `Bearer ${token}` } });

test("drafts route: needs a signed-in user", async () => {
  net = stubFetch(authHandler);
  assert.equal((await route.GET(new Request("https://app.test/api/ebay/drafts"))).status, 401);
  assert.equal((await route.GET(get("bad-token"))).status, 401);
  assert.ok(!net.calls.some((c) => c.url.includes("/rest/v1/")), "no table read without a user");
});

test("drafts route: asks only for this user's ebay drafts, joined to the card, and never calls eBay", async () => {
  let query: URL | undefined;
  net = stubFetch(authHandler, rest({ listings: (_m, url) => { query = url; return Response.json([ROW]); } }));
  const res = await route.GET(get());
  assert.equal(res.status, 200);
  assert.equal(query?.searchParams.get("user_id"), "eq.U1");
  assert.equal(query?.searchParams.get("channel"), "eq.ebay");
  assert.equal(query?.searchParams.get("status"), "eq.draft");
  assert.match(query?.searchParams.get("select") ?? "", /cards!listings_card_id_fkey\(player_names,card_number,parallel,set_name,year\)/);
  assert.ok(net.calls.every((c) => c.url.startsWith("https://sb.test/")), "DB only");
  const { drafts } = await res.json();
  assert.equal(drafts.length, 1);
  assert.deepEqual(drafts[0].card, ROW.cards);
  assert.equal(drafts[0].external_id, "OFFER-123");
  assert.equal(drafts[0].price_cents, 1250);
});

test("drafts route: a missing card join is null, an array join is unwrapped, a read error is a 500", async () => {
  net = stubFetch(authHandler, rest({ listings: [{ ...ROW, cards: null }, { ...ROW, id: "L2", cards: [ROW.cards] }] }));
  const { drafts } = await (await route.GET(get())).json();
  assert.equal(drafts[0].card, null);
  assert.equal(drafts[1].card.player_names, "Caleb Williams");
  net.restore();
  net = stubFetch(authHandler, rest({ listings: () => pgError("boom", 500) }));
  assert.equal((await route.GET(get())).status, 500);
});

// Render the element tree to text (function components expanded, host elements walked).
type El = { type: unknown; props: { children?: unknown; href?: string } };
const render = (n: unknown): { text: string; hrefs: string[] } => {
  const hrefs: string[] = [];
  const walk = (x: unknown): string => {
    if (x === null || x === undefined || typeof x === "boolean") return "";
    if (typeof x === "string" || typeof x === "number") return String(x);
    if (Array.isArray(x)) return x.map(walk).join(" ");
    const el = x as El;
    if (typeof el.type === "function") return walk((el.type as (p: unknown) => ReactNode)(el.props));
    if (el.props.href) hrefs.push(el.props.href);
    return walk(el.props.children);
  };
  return { text: walk(n), hrefs };
};

test("drafts section: a row shows the card, EUR price, date and a Seller Hub link", () => {
  const draft = { ...ROW, card: ROW.cards };
  const { text, hrefs } = render(view.EbayDrafts({ drafts: [draft] }));
  for (const part of ["Your drafts", "Caleb Williams", "2026 Chrome", "#35", "Gold Wave Refractor", "OFFER-123"]) assert.ok(text.includes(part), part);
  assert.match(text, /12,50\s*€/);
  assert.ok(new Date("2026-12-10T09:00:00Z").toLocaleDateString() && text.includes(new Date("2026-12-10T09:00:00Z").toLocaleDateString()));
  assert.deepEqual(hrefs, ["https://www.ebay.com/sh/ovf/OFFER-123"]);
});

test("drafts section: empty state, loading, error, and a draft without an offer id or card still render", () => {
  assert.match(render(view.EbayDrafts({ drafts: [] })).text, /No eBay drafts\./);
  assert.match(render(view.EbayDrafts({ drafts: null })).text, /Loading/);
  assert.match(render(view.EbayDrafts({ drafts: null, error: "Could not read your drafts." })).text, /Could not read your drafts\./);
  const odd = render(view.EbayDrafts({ drafts: [{ ...ROW, external_id: null, card: null, price_cents: null }] }));
  assert.match(odd.text, /Caleb Williams|2026 Topps Chrome/); // falls back to the stored title
  assert.deepEqual(odd.hrefs, [view.SELL_URL]);
});

test("drafts route: no cap - walks every page so drafts beyond the first 1000 are listed", async () => {
  const offsets: (string | null)[] = [];
  const mk = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ ...ROW, id: `L${from + i}` }));
  net = stubFetch(authHandler, rest({ listings: (_m, url) => {
    const off = url.searchParams.get("offset"); offsets.push(off);
    return Response.json(Number(off ?? 0) === 0 ? mk(1000, 0) : mk(5, 1000));
  } }));
  const { drafts } = await (await route.GET(get())).json();
  assert.equal(drafts.length, 1005);
  assert.equal(offsets[1], "1000");
  assert.equal(offsets.length, 2);
});
