"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { usePhotoToken } from "@/lib/usePhotoToken";
import { centsToInput, ebayTitle, MONEY_HINT, money, moneyField } from "@/lib/format";
import { STATUS_LABEL, type Card, type Channel, type Sale, type Status } from "@/lib/types";
import type { CardDraft } from "@/lib/importer";
import ValueHistory from "@/components/ValueHistory";
import EbayCatalogMatch from "@/components/EbayCatalogMatch";
import { lotMemberBlock } from "@/lib/lotGuard";
import { duplicateCardRow, saleRollbackMessage } from "@/lib/cardCopy";
import { STALE_MESSAGE, interpretUpdate, saveNext } from "@/lib/cardSave";
import { cardPhotoUrls } from "@/lib/cardPhotos";
import { BADGE_TITLE, scpSearchUrl, sourceBadge } from "@/lib/priceBadge";
import { recordValueHistory, valueHistoryRows, type ValueFields } from "@/lib/valueHistory";

const EMPTY: CardDraft = {
  year: 2026, brand: "Topps", set_name: "", subset: null, card_number: "", player_names: "", team: null,
  jersey_number: null, parallel: null, serial_to: null, serial_number: null, is_rookie: false, is_auto: false,
  auto_type: null, is_patch: false, grader: null, grade: null, grading_candidate: null, cost_cents: null,
  comp_cents: null, estimate_cents: null, list_price_cents: null, status: "in_stock", ebay_epid: null, ebay_catalog_title: null,
  ebay_reference_ids: null, price_source_url: null, notes: null,
};

/** The plain-words refusal when this card sits in a live lot (draft or listed), else null. */
async function liveLotBlock(lotId: string | null | undefined): Promise<string | null> {
  if (!lotId) return null;
  const { data, error } = await supabase.from("lots").select("status").eq("id", lotId).maybeSingle();
  if (error) return `Could not check the card's lot: ${error.message}`;
  return lotMemberBlock(lotId, (data as { status: string } | null)?.status);
}

const nullIfBlank = (v: string) => (v.trim() === "" ? null : v);
const intOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

export default function CardPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = id === "new";
  const router = useRouter();
  const [card, setCard] = useState<CardDraft | null>(isNew ? EMPTY : null);
  const [money_, setMoney] = useState({ cost: "", comp: "", estimate: "", list: "" });
  const [sales, setSales] = useState<Sale[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [loadedStatus, setLoadedStatus] = useState<Status | null>(null); // the status as stored, to spot a status change on save
  const [loadedAt, setLoadedAt] = useState<string | null>(null); // updated_at as loaded: the stale-row guard on save
  const [ebayListing, setEbayListing] = useState<{ external_id: string | null; status: string; price_cents: number | null; format: string | null } | null>(null);
  const [loadedValues, setLoadedValues] = useState<ValueFields | null>(null); // the estimate/comp as stored, so a save only logs real changes

  useEffect(() => {
    if (isNew) return;
    supabase.from("cards").select("*").eq("id", id).single().then(({ data, error }) => {
      if (error) return setMsg(error.message);
      const c = data as Card;
      setCard(c);
      setLoadedStatus(c.status);
      setLoadedAt(c.updated_at);
      setLoadedValues({ estimate_cents: c.estimate_cents, comp_cents: c.comp_cents });
      setMoney({ cost: centsToInput(c.cost_cents), comp: centsToInput(c.comp_cents), estimate: centsToInput(c.estimate_cents), list: centsToInput(c.list_price_cents) });
    });
    supabase.from("sales").select("*").eq("card_id", id).order("sold_at").then(({ data }) => setSales((data as Sale[]) ?? []));
    supabase.from("listings").select("external_id, status, price_cents, format").eq("card_id", id).eq("channel", "ebay").then(({ data }) => {
      const rows = (data ?? []) as { external_id: string | null; status: string; price_cents: number | null; format: string | null }[];
      setEbayListing(rows.find((l) => l.status === "active") ?? rows[0] ?? null);
    });
  }, [id, isNew]);

  if (!card) return <p role="status" className="animate-pulse text-sm text-zinc-500">{msg ?? "Loading…"}</p>;

  const set = <K extends keyof CardDraft>(k: K, v: CardDraft[K]) => setCard({ ...card, [k]: v });

  async function save(andNew = false) {
    if (!card) return;
    if (!card.card_number.trim() || !card.player_names.trim()) return setMsg("Card number and player are required.");
    const cost = moneyField(money_.cost), comp = moneyField(money_.comp), estimate = moneyField(money_.estimate), list = moneyField(money_.list);
    if (cost.bad || comp.bad || estimate.bad || list.bad) return setMsg(MONEY_HINT);
    if (!isNew && loadedStatus !== null && card.status !== loadedStatus) {
      // a lot member that is in a live lot changes status through the lot, never on its own
      const why = await liveLotBlock((card as Card).lot_id);
      if (why) return setMsg(why);
    }
    setSaving(true);
    setMsg(null);
    // lot membership is managed on the lots page only: never write a possibly stale lot_id back
    const { lot_id: _lot, ...rest } = card as Card;
    const row = {
      ...rest,
      cost_cents: cost.cents,
      comp_cents: comp.cents,
      estimate_cents: estimate.cents,
      list_price_cents: list.cents,
    };
    const next = saveNext(isNew, andNew);
    let savedId: string | null = null;
    if (isNew) {
      const res = await supabase.from("cards").insert(row).select("id").single();
      if (res.error) { setSaving(false); return setMsg(res.error.message); }
      savedId = res.data.id;
    } else {
      // only apply if nobody else changed the card since it was loaded; no loaded version, no save
      if (!loadedAt) { setSaving(false); return setMsg(STALE_MESSAGE); }
      const res = await supabase.from("cards").update(row).eq("id", id).eq("updated_at", loadedAt).select("*");
      const out = interpretUpdate(res.error, (res.data as Card[] | null) ?? null);
      if (out.kind !== "saved") { setSaving(false); return setMsg(out.message); }
      if (next === "stay") {
        // refresh the state in place from the stored row; the card stays mounted
        const c = out.row;
        setCard(c);
        setLoadedStatus(c.status);
        setLoadedAt(c.updated_at);
      setLoadedValues({ estimate_cents: c.estimate_cents, comp_cents: c.comp_cents });
        setMoney({ cost: centsToInput(c.cost_cents), comp: centsToInput(c.comp_cents), estimate: centsToInput(c.estimate_cents), list: centsToInput(c.list_price_cents) });
      }
    }
    setSaving(false);
    if (next === "next-card") {
      // keep set + player context for fast entry of the next card
      setCard({ ...EMPTY, year: card.year, brand: card.brand, set_name: card.set_name, team: card.team });
      setMoney({ cost: "", comp: "", estimate: "", list: "" });
      setMsg("Saved. Next card:");
      if (!isNew) router.push("/cards/new");
    } else if (next === "open-saved") {
      router.push(`/cards/${savedId}`);
    } else {
      setMsg("Saved.");
    }
  }

  async function remove() {
    if (!confirm("Delete this card permanently? This can't be undone.")) return;
    const { error } = await supabase.from("cards").delete().eq("id", id);
    if (error) return setMsg(error.message);
    router.push("/");
  }

  async function duplicate() {
    if (!card) return;
    // a copy is a NEW card: no inherited primary key, owner or timestamps, and never "sold" (it has no sale)
    const { data, error } = await supabase.from("cards").insert(duplicateCardRow(card as Card)).select("id").single();
    if (error) return setMsg(error.message);
    router.push(`/cards/${data.id}`);
  }

  const title = ebayTitle(card);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <div className="min-w-0 space-y-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Link href="/" className="tap text-sm text-zinc-500 hover:text-zinc-900">← Inventory</Link>
          <h1>{isNew ? "Add card" : `${card.player_names} #${card.card_number}`}</h1>
          {(card as Card).unverified && (
            <p className="rounded bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Unverified: this card was not matched to a checklist. Correcting the player, number or set clears this when you save.{" "}
              <button type="button" className="tap underline" onClick={() => setCard({ ...card, unverified: false } as CardDraft)}>I checked it: mark verified</button>
            </p>
          )}
        </div>

        {/* phones: the sale form sits right under the title (the desktop copy stays in the side column) */}
        {!isNew && <div className="lg:hidden"><SalesBox mobile cardId={id} lotId={(card as Card).lot_id ?? null} cost={card.cost_cents} sales={sales} onChange={(s) => { setSales(s); if (s.length) set("status", "sold"); }} /></div>}

        {!isNew && (
          <CardPhotos userId={(card as Card & { user_id?: string }).user_id} cardId={id} photoUrl={(card as Card & { photo_url?: string | null }).photo_url} label={`${card.player_names} ${card.set_name ?? ""}`.replace(/\s+/g, " ").trim()} />
        )}

        {!isNew && ebayListing?.external_id && (
          <p className="text-sm">
            <a href={`https://www.ebay.de/itm/${ebayListing.external_id}`} target="_blank" rel="noreferrer" className="tap font-medium text-brand-700 underline">
              eBay listing {ebayListing.status === "draft" ? "(draft)" : ""}{ebayListing.price_cents != null ? ` · ${centsToInput(ebayListing.price_cents)} €` : ""} ↗
            </a>
          </p>
        )}

        <Section title="Card">
          <Field label="Year"><input className="input" inputMode="numeric" value={card.year ?? ""} onChange={(e) => set("year", intOrNull(e.target.value))} /></Field>
          <Field label="Brand"><input className="input" value={card.brand ?? ""} onChange={(e) => set("brand", nullIfBlank(e.target.value))} /></Field>
          <Field label="Set"><input className="input" placeholder="Flagship, Inception…" value={card.set_name ?? ""} onChange={(e) => set("set_name", nullIfBlank(e.target.value))} /></Field>
          <Field label="Insert / subset"><input className="input" placeholder="Wild Card Moments…" value={card.subset ?? ""} onChange={(e) => set("subset", nullIfBlank(e.target.value))} /></Field>
          <Field label="Card number *"><input className="input" value={card.card_number} onChange={(e) => set("card_number", e.target.value)} /></Field>
          <Field label="Player(s) *" wide><input className="input" value={card.player_names} onChange={(e) => set("player_names", e.target.value)} /></Field>
          <Field label="Team"><input className="input" value={card.team ?? ""} onChange={(e) => set("team", nullIfBlank(e.target.value))} /></Field>
          <Field label="Jersey #"><input className="input" value={card.jersey_number ?? ""} onChange={(e) => set("jersey_number", nullIfBlank(e.target.value))} /></Field>
        </Section>

        <Section title="Variant">
          <Field label="Parallel"><input className="input" placeholder="blank = base" value={card.parallel ?? ""} onChange={(e) => set("parallel", nullIfBlank(e.target.value))} /></Field>
          <Field label="Numbered to (/N)"><input className="input" inputMode="numeric" value={card.serial_to ?? ""} onChange={(e) => set("serial_to", intOrNull(e.target.value))} /></Field>
          <Field label="Copy # (e.g. 24)"><input className="input" inputMode="numeric" value={card.serial_number ?? ""} onChange={(e) => set("serial_number", intOrNull(e.target.value))} /></Field>
          <Field label="Autograph">
            <select className="input" value={card.is_auto ? card.auto_type ?? "yes" : "no"}
              onChange={(e) => {
                const v = e.target.value;
                setCard({ ...card, is_auto: v !== "no", auto_type: v === "on_card" || v === "sticker" ? v : null });
              }}>
              <option value="no">No</option>
              <option value="on_card">On-card</option>
              <option value="sticker">Sticker</option>
              <option value="yes">Yes (type unknown)</option>
            </select>
          </Field>
          <Checks>
            <label className="tick"><input type="checkbox" checked={card.is_rookie} onChange={(e) => set("is_rookie", e.target.checked)} /> Rookie (RC)</label>
            <label className="tick"><input type="checkbox" checked={card.is_patch} onChange={(e) => set("is_patch", e.target.checked)} /> Patch / relic</label>
          </Checks>
        </Section>

        <Section title="Grading">
          <Field label="Grade it?">
            <select className="input" value={card.grading_candidate ?? ""} onChange={(e) => set("grading_candidate", (e.target.value || null) as CardDraft["grading_candidate"])}>
              <option value="">—</option><option value="yes">Yes</option><option value="maybe">Maybe</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Grader"><input className="input" placeholder="PSA, BGS, SGC" value={card.grader ?? ""} onChange={(e) => set("grader", nullIfBlank(e.target.value))} /></Field>
          <Field label="Grade"><input className="input" value={card.grade ?? ""} onChange={(e) => set("grade", nullIfBlank(e.target.value))} /></Field>
        </Section>

        <Section title="Money & status">
          <Field label="Status">
            <select className="input" value={card.status} onChange={(e) => set("status", e.target.value as Status)}>
              {(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </Field>
          <Field label="Cost ($)"><input className="input" inputMode="decimal" value={money_.cost} onChange={(e) => setMoney({ ...money_, cost: e.target.value })} /></Field>
          <Field label="Price — last eBay comp ($)"><input className="input" inputMode="decimal" value={money_.comp} onChange={(e) => setMoney({ ...money_, comp: e.target.value })} /></Field>
          <Field label="Est. price ($)"><input className="input" inputMode="decimal" value={money_.estimate} onChange={(e) => setMoney({ ...money_, estimate: e.target.value })} /></Field>
          <Field label="eBay list price ($)"><input className="input" inputMode="decimal" value={money_.list} onChange={(e) => setMoney({ ...money_, list: e.target.value })} /></Field>
          <Field label="Price source link" wide><input className="input" value={card.price_source_url ?? ""} onChange={(e) => set("price_source_url", nullIfBlank(e.target.value))} /></Field>
        </Section>

        <Section title="Notes">
          <div className="sm:col-span-4">
            <textarea className="input min-h-20" value={card.notes ?? ""} onChange={(e) => set("notes", nullIfBlank(e.target.value))} />
          </div>
        </Section>

        {msg && <p className={msg.startsWith("Saved") ? "text-sm text-green-700" : "text-sm text-red-600"}>{msg}</p>}
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <button className="btn-primary justify-center" disabled={saving} onClick={() => save()}>Save</button>
          <button className="btn justify-center" disabled={saving} onClick={() => save(true)}>Save & add another</button>
          {!isNew && <button className="btn justify-center" onClick={duplicate}>Duplicate</button>}
          {!isNew && <button className="btn justify-center text-red-600 sm:ml-auto" onClick={remove}>Delete</button>}
        </div>
      </div>

      <aside className="min-w-0 space-y-4 lg:sticky lg:top-20 lg:self-start">
        <div className="card space-y-3 p-4">
          <h2 className="text-sm font-semibold">eBay</h2>
          <div>
            <div className="label">Listing title ({title.length}/80)</div>
            <div className="flex gap-2">
              <p className="min-w-0 flex-1 break-words rounded-md bg-zinc-50 p-2 text-sm">{title}</p>
              <button className="btn self-start" onClick={() => navigator.clipboard.writeText(title)}>Copy</button>
            </div>
          </div>
          <Field label="eBay catalog ID (ePID)">
            <input className="input" value={card.ebay_epid ?? ""} onChange={(e) => set("ebay_epid", nullIfBlank(e.target.value.replace(/\D/g, "")))} />
          </Field>
          {card.ebay_epid && (
            <a className="tap block text-xs text-brand-700 hover:underline" href={`https://www.ebay.com/p/${card.ebay_epid}`} target="_blank" rel="noreferrer">
              {card.ebay_catalog_title ?? "Open catalog page"} ↗
            </a>
          )}
          {!isNew && !card.ebay_epid && (
            <EbayCatalogMatch cardId={id} onConfirmed={(epid, title) => setCard((c) => (c ? { ...c, ebay_epid: epid, ebay_catalog_title: title } : c))} />
          )}
          {!isNew && ("lot_id" in card && (card as Card).lot_id ? (
            <p className="rounded bg-brand-50 p-2 text-xs text-brand-800">
              This card is part of a lot, so it cannot be listed on its own. <Link href="/lots" className="underline">See lots →</Link>
            </p>
          ) : <EbayDraftButton cardId={id} defaultCents={card.list_price_cents ?? card.estimate_cents ?? null} />)}
        </div>

        {!isNew && (
          <>
            <ValueHistory cardId={id} onRecorded={(c) => { setMoney((m) => ({ ...m, estimate: centsToInput(c) })); setCard((p) => (p ? { ...p, estimate_cents: c } : p)); }} />
            <PricingPanel cardId={id} card={card as Card} onApplied={(c, e, src) => {
              if (c) { setMoney((m) => ({ ...m, comp: centsToInput(c) })); setCard((p) => (p ? { ...p, comp_cents: c } : p)); }
              if (e) { setMoney((m) => ({ ...m, estimate: centsToInput(e) })); setCard((p) => (p ? { ...p, estimate_cents: e, estimate_source: src ?? (p as Card).estimate_source } as CardDraft : p)); }
            }} />
            <Link href={`/cards/${id}/research`} className="btn w-full justify-center">Price research &amp; eBay comps →</Link>
          </>
        )}

        {!isNew && <div className="hidden lg:block"><SalesBox cardId={id} lotId={(card as Card).lot_id ?? null} cost={card.cost_cents} sales={sales} onChange={(s) => { setSales(s); if (s.length) set("status", "sold"); }} /></div>}
      </aside>
    </div>
  );
}

type Asks = { tier: "exact" | "set" | "player"; query: string; comps: { title: string; price_cents: number; url: string | null }[]; median_cents: number };
type Panel = {
  sold: { note: string };
  pc_exact: { cents: number; parallel: string | null; card_no: string } | null;
  estimates: { key: "strict" | "relaxed"; method: string; cents: number }[];
  cc_error: string | null;
  scp_url?: string | null;
  asks: Asks | null;
  asks_error: string | null;
  psa10: { cents: number | null; estimated?: boolean; note?: string };
  rate_note: string;
};
type PanelState = { kind: "idle" | "loading" } | { kind: "ready"; panel: Panel; note?: string } | { kind: "error"; message: string };

const TIER_WORDS = { exact: "the exact card", set: "the set tier (right card, any parallel/number)", player: "the player + year tier" } as const;

/** The one pricing button and its panel (S19): sold, platform estimates, the cheapest live eBay asks, the PSA 10.
 * Tapping a value writes it into the matching card field (comp -> Price, estimate -> Est. price), in euro; the
 * listing price is never touched. The research page keeps the deep view. */
function PricingPanel({ cardId, card, onApplied }: { cardId: string; card: Card; onApplied: (comp: number | null, estimate: number | null, source: string | null) => void }) {
  const [state, setState] = useState<PanelState>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  const authHeader = async () => ({ authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token ?? ""}` });

  async function open() {
    setState({ kind: "loading" });
    const res = await fetch(`/api/cards/${cardId}/pricing`, { method: "POST", headers: await authHeader() });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return setState({ kind: "error", message: j.error ?? `The pricing lookup failed (HTTP ${res.status}).` });
    setState({ kind: "ready", panel: j as Panel });
  }

  async function apply(what: "pc" | "asks" | "estimate_strict" | "estimate_relaxed") {
    if (state.kind !== "ready") return;
    setBusy(true);
    const res = await fetch(`/api/cards/${cardId}/price`, { method: "POST", headers: { ...(await authHeader()), "content-type": "application/json" }, body: JSON.stringify({ apply: what }) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setState({ kind: "ready", panel: state.panel, note: `Not written: ${j.error ?? `HTTP ${res.status}`}` });
    setState({ kind: "ready", panel: state.panel, note: j.note });
    onApplied(j.comp_cents ?? null, j.estimate_cents ?? null, typeof j.source === "string" ? j.source : null);
  }

  const p = state.kind === "ready" ? state.panel : null;
  const estBadge = card.estimate_cents != null ? sourceBadge(card.estimate_source) : null;
  const shown = card.comp_cents ?? card.list_price_cents;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold">Pricing</h2>
        <a href={p?.scp_url ?? scpSearchUrl(card)} target="_blank" rel="noreferrer" className="tap text-xs font-medium text-brand-700 underline" title={p?.scp_url ? "This card on SportsCardsPro" : "Search this card on SportsCardsPro"}>SCP ↗</a>
      </div>
      <p className="flex flex-wrap gap-x-4 text-sm tabular-nums">
        <span>Price {money(shown)}</span>
        <span className="text-zinc-600" title={estBadge ? BADGE_TITLE[estBadge] : undefined}>est. {money(card.estimate_cents)}{estBadge ? ` - ${estBadge}` : ""}</span>
      </p>
      <button className="btn w-full justify-center" disabled={state.kind === "loading" || busy} onClick={open}>
        {state.kind === "loading" ? "Looking up prices…" : "Look up prices"}
      </button>
      {p && (
        <div className="card divide-y divide-zinc-100 p-3 text-sm [&>*]:py-2.5 [&>:first-child]:pt-0 [&>:last-child]:pb-0">
          {p.pc_exact && (
            <div>
              <div className="mb-0.5 text-xs font-semibold text-zinc-500">Price store (sold-based, not live eBay){p.pc_exact.parallel ? ` · ${p.pc_exact.parallel}` : ""}</div>
              <button disabled={busy} className="btn w-full justify-between tabular-nums text-brand-700" onClick={() => apply("pc")}><span>{money(p.pc_exact.cents)}</span><span>→ comp + est.</span></button>
            </div>
          )}
          <div><div className="mb-0.5 text-xs font-semibold text-zinc-500">Sold</div><div>{p.sold.note}</div></div>
          <div>
            <div className="mb-0.5 text-xs font-semibold text-zinc-500">Platform estimate</div>
            {p.estimates.length ? p.estimates.map((e) => (
              <div key={e.key} className="space-y-1">
                <span className="block text-xs text-zinc-500">{e.method}</span>
                <button disabled={busy} className="btn w-full justify-between tabular-nums text-brand-700" onClick={() => apply(e.key === "strict" ? "estimate_strict" : "estimate_relaxed")}><span>{money(e.cents)}</span><span>→ est.</span></button>
              </div>
            )) : <div><span className="text-zinc-500">{p.cc_error ?? "No platform estimate on file."}</span></div>}
          </div>
          <div>
            <div className="mb-0.5 text-xs font-semibold text-zinc-500">eBay asks{p.asks ? ` · ${TIER_WORDS[p.asks.tier]}` : ""}</div>
            {p.asks ? (
              <>
                {p.asks.comps.map((c, i) => (
                  <div key={i} className="flex items-baseline justify-between gap-2">
                    {c.url ? <a className="tap min-w-0 flex-1 text-brand-700 hover:underline" href={c.url} target="_blank" rel="noreferrer"><span className="truncate">{c.title || "Listing"}</span>&nbsp;↗</a> : <span className="min-w-0 flex-1 truncate">{c.title || "Listing"}</span>}
                    <b className="tabular-nums">{money(c.price_cents)}</b>
                  </div>
                ))}
                <button disabled={busy} className="btn mt-1 w-full justify-between text-brand-700" onClick={() => apply("asks")}>
                  Use {money(p.asks.median_cents)} → {p.asks.tier === "exact" ? "comp" : "est."}
                </button>
              </>
            ) : <div className="text-zinc-500">{p.asks_error ?? "No active listings found."}</div>}
          </div>
          <div>
            <div className="mb-0.5 text-xs font-semibold text-zinc-500">PSA 10</div>
            <div>{p.psa10.cents !== null ? `${money(p.psa10.cents)}${p.psa10.estimated ? " (estimate)" : ""}` : p.psa10.note}</div>
          </div>
          <p className="text-xs text-zinc-500">{p.rate_note}</p>
        </div>
      )}
      {state.kind === "loading" && <p role="status" className="animate-pulse text-xs text-zinc-500">Asking eBay and the platform estimate…</p>}
      {state.kind === "ready" && state.note && <p role="status" className="text-xs text-emerald-700">{state.note}</p>}
      {state.kind === "error" && <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">{state.message}</p>}
    </div>
  );
}

type DraftState =
  | { kind: "idle" | "working" }
  | { kind: "done"; draftsUrl: string; already: boolean }
  | { kind: "connect" }
  | { kind: "error"; message: string };

function EbayDraftButton({ cardId, defaultCents }: { cardId: string; defaultCents: number | null }) {
  const [state, setState] = useState<DraftState>({ kind: "idle" });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ format: "fixed_price" as "fixed_price" | "auction", price: "", days: "7", bin: "", bestOffer: false, quantity: "1" });
  const [formErr, setFormErr] = useState<string | null>(null);
  const [releaseMsg, setReleaseMsg] = useState<string | null>(null);
  const [releasing, setReleasing] = useState(false);
  const authHeader = async () => ({ authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token ?? ""}` });

  function openForm() {
    setForm((f) => ({ ...f, price: defaultCents != null ? centsToInput(defaultCents) : "" }));
    setFormErr(null);
    setOpen(true);
  }

  async function create() {
    const price = moneyField(form.price);
    if (price.cents === null || price.cents <= 0) return setFormErr(form.price.trim() === "" ? "Enter the price." : price.cents === null ? MONEY_HINT : "The price must be more than zero.");
    const quantity = Number(form.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) return setFormErr("The quantity must be a whole number from 1 to 10.");
    const spec: Record<string, unknown> = { format: form.format, priceCents: price.cents, ...(quantity !== 1 ? { quantity } : {}) };
    if (form.format === "auction") {
      spec.durationDays = Number(form.days);
      if (form.bin.trim() !== "") {
        const bin = moneyField(form.bin);
        if (bin.cents === null) return setFormErr(MONEY_HINT);
        if (bin.cents <= price.cents) return setFormErr("The Buy It Now price must be higher than the start price.");
        spec.buyItNowCents = bin.cents;
      }
    } else if (form.bestOffer) spec.bestOffer = true;
    setFormErr(null);
    setOpen(false);
    setState({ kind: "working" });
    const res = await fetch("/api/ebay/draft", { method: "POST", headers: { ...(await authHeader()), "content-type": "application/json" }, body: JSON.stringify({ card_id: cardId, spec }) });
    const j = await res.json().catch(() => ({}));
    if (res.ok) return setState({ kind: "done", draftsUrl: j.draftsUrl, already: !!j.already });
    setState(j.error === "not_connected" ? { kind: "connect" } : { kind: "error", message: j.message ?? "Could not create the draft." });
  }

  async function release() {
    setReleasing(true);
    setReleaseMsg(null);
    try {
      const res = await fetch("/api/ebay/draft", { method: "DELETE", headers: { ...(await authHeader()), "content-type": "application/json" }, body: JSON.stringify({ card_id: cardId }) });
      const j = await res.json().catch(() => ({}));
      setReleaseMsg(res.ok ? "Draft released. The card can go in a lot again." : (j.message ?? "Could not release the draft."));
    } finally {
      setReleasing(false);
    }
  }

  async function connect() {
    const res = await fetch(`/api/ebay/auth/start?return=${encodeURIComponent(`/cards/${cardId}`)}`, { headers: await authHeader() });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.url) window.location.href = j.url;
    else setState({ kind: "error", message: j.message ?? "Could not start the eBay connection." });
  }

  return (
    <div className="space-y-2">
      {open ? (
        <div className="space-y-2 rounded-md border border-zinc-200 p-3">
          <Field label="Format">
            <select className="input" value={form.format} onChange={(e) => setForm({ ...form, format: e.target.value as "fixed_price" | "auction" })}>
              <option value="fixed_price">Fixed price</option>
              <option value="auction">Auction</option>
            </select>
          </Field>
          <Field label={form.format === "auction" ? "Starting price (€)" : "Price (€)"}>
            <input className="input" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          </Field>
          {form.format === "auction" ? (
            <>
              <Field label="Duration">
                <select className="input" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })}>
                  {[1, 3, 5, 7, 10].map((d) => <option key={d} value={d}>{d} {d === 1 ? "day" : "days"}</option>)}
                </select>
              </Field>
              <Field label="Buy It Now price (€, optional)">
                <input className="input" inputMode="decimal" value={form.bin} onChange={(e) => setForm({ ...form, bin: e.target.value })} />
              </Field>
            </>
          ) : (
            <>
              <p className="text-xs text-zinc-500">Duration: good &apos;til cancelled (the only length eBay allows for fixed price).</p>
              <label className="tap flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.bestOffer} onChange={(e) => setForm({ ...form, bestOffer: e.target.checked })} /> Accept Best Offers
              </label>
            </>
          )}
          <Field label="Quantity">
            <input className="input" inputMode="numeric" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value.replace(/\D/g, "") })} />
          </Field>
          <p className="text-xs text-zinc-500">Prices are in euro, converted to dollars for eBay. This does not change the card&apos;s own price.</p>
          {formErr && <p role="alert" className="text-xs text-red-700">{formErr}</p>}
          <div className="flex gap-2">
            <button className="btn flex-1 justify-center" onClick={create}>Create draft</button>
            <button className="btn flex-1 justify-center" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button className="btn w-full justify-center" disabled={state.kind === "working"} onClick={openForm}>
          {state.kind === "working" ? "Creating draft…" : "Create eBay draft"}
        </button>
      )}
      <button className="tap text-xs text-zinc-500 underline" disabled={releasing} onClick={release}>
        {releasing ? "Releasing draft…" : "Release draft"}
      </button>
      {releaseMsg && <p className="text-xs text-zinc-600">{releaseMsg}</p>}
      {state.kind === "done" && (
        <p role="status" className="text-xs text-emerald-700">
          {state.already ? "A draft already exists for this card. " : "Draft created. "}
          <a className="underline" href={state.draftsUrl} target="_blank" rel="noreferrer">Open Seller Hub drafts ↗</a> to add photos and check it.
        </p>
      )}
      {state.kind === "connect" && (
        <p className="text-xs text-amber-700">
          Connect your eBay account first. <button className="underline" onClick={connect}>Connect eBay</button>
        </p>
      )}
      {state.kind === "error" && <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">{state.message}</p>}
    </div>
  );
}

/** Today as YYYY-MM-DD in the phone's own time zone (toISOString would give the UTC day). */
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function SalesBox({ mobile, cardId, lotId, cost, sales, onChange }: { mobile?: boolean; cardId: string; lotId: string | null; cost: number | null; sales: Sale[]; onChange: (s: Sale[]) => void }) {
  const [form, setForm] = useState({ channel: (mobile ? "show" : "ebay") as Channel, price: "", fees: "", shipping: "", date: localToday() });
  const [err, setErr] = useState<string | null>(null);

  async function add() {
    const priceF = moneyField(form.price), feesF = moneyField(form.fees), shipF = moneyField(form.shipping);
    if (priceF.cents === null) return setErr(form.price.trim() === "" ? "Enter the sale price." : MONEY_HINT);
    if (feesF.bad || shipF.bad) return setErr(MONEY_HINT);
    const price = priceF.cents;
    const lotWhy = await liveLotBlock(lotId);
    if (lotWhy) return setErr(lotWhy);
    const { count, error: countErr } = await supabase.from("sales").select("id", { count: "exact", head: true }).eq("card_id", cardId);
    if (countErr) return setErr(countErr.message);
    if (count) return setErr("This card already has a sale recorded.");
    const { data, error } = await supabase.from("sales").insert({
      card_id: cardId, channel: form.channel, sold_at: form.date, price_cents: price,
      fees_cents: feesF.cents ?? 0, shipping_cents: shipF.cents ?? 0,
    }).select("*").single();
    if (error) return setErr(error.message);
    const { error: statusErr } = await supabase.from("cards").update({ status: "sold" }).eq("id", cardId);
    if (statusErr) {
      // no sale row on a card that isn't sold: check the rollback, a silent failure leaves an orphan sale
      const { error: rollbackErr } = await supabase.from("sales").delete().eq("id", (data as Sale).id);
      return setErr(saleRollbackMessage(statusErr.message, rollbackErr?.message ?? null));
    }
    onChange([...sales, data as Sale]);
    setForm({ ...form, price: "", fees: "", shipping: "" });
    setErr(null);
  }

  return (
    <div className="card space-y-3 p-4">
      <h2 className="text-sm font-semibold">Sale</h2>
      {sales.map((s) => {
        const profit = s.price_cents - s.fees_cents - s.shipping_cents - (cost ?? 0);
        return (
          <div key={s.id} className="rounded-md bg-zinc-50 p-2 text-sm">
            <div className="flex flex-wrap justify-between gap-x-2"><span>{s.sold_at} · {s.channel}{s.source === "ebay-import" ? " · imported from eBay" : ""}</span><b>{money(s.price_cents)}</b></div>
            <div className="text-xs text-zinc-500">fees {money(s.fees_cents)} · ship {money(s.shipping_cents)} · cost {money(cost)}</div>
            <div className={`text-sm font-medium ${profit >= 0 ? "text-emerald-700" : "text-red-600"}`}>Profit {money(profit)}</div>
          </div>
        );
      })}
      <div className="grid gap-2 sm:grid-cols-2">
        <select className="input" value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value as Channel })}>
          <option value="ebay">eBay</option><option value="whatnot">Whatnot</option><option value="show">Card show</option><option value="other">Other</option>
        </select>
        <input className="input" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <input className="input" placeholder="Sold for $" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
        <input className="input" placeholder="Fees $" inputMode="decimal" value={form.fees} onChange={(e) => setForm({ ...form, fees: e.target.value })} />
        <input className="input sm:col-span-2" placeholder="Shipping cost $" inputMode="decimal" value={form.shipping} onChange={(e) => setForm({ ...form, shipping: e.target.value })} />
      </div>
      {err && <p className="text-xs text-red-600">{err}</p>}
      <button className={`${mobile ? "btn-primary" : "btn"} w-full justify-center`} onClick={add}>Record sale</button>
    </div>
  );
}

/** Front and back photos side by side (stacked on a phone). A missing photo, or no photo URL at all, is a plain
 * labelled box, never a broken image icon. */
function CardPhotos({ userId, cardId, label, photoUrl }: { userId: string | null | undefined; cardId: string; label: string; photoUrl?: string | null }) {
  // the src chain per side: the stored scan photo (auth-gated route) first, then the
  // imported eBay gallery photo, then the placeholder. The back has no eBay gallery.
  const pt = usePhotoToken();
  const scan = (side: "front" | "back") => (pt ? `/api/cards/${cardId}/photo?side=${side}&pt=${encodeURIComponent(pt)}` : null);
  const scanFront = scan("front");
  const scanBack = scan("back");
  void userId; void process.env.NEXT_PUBLIC_PHOTO_BASE_URL; // the scan route replaces the static base
  return (
    <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
      <CardPhoto src={scanFront ? [scanFront, photoUrl ?? null] : null} side="front" label={label} />
      <CardPhoto src={[scanBack]} side="back" label={label} />
    </div>
  );
}

function CardPhoto({ src, side, label }: { src: (string | null)[] | string | null; side: "front" | "back"; label: string }) {
  const chain = (Array.isArray(src) ? src : [src]).filter((x): x is string => !!x);
  const [idx, setIdx] = useState(0);
  useEffect(() => setIdx(0), [chain.join("|")]);
  const current = chain[idx] ?? null;
  if (!current) {
    return <div className="flex h-24 items-center justify-center rounded-md border border-zinc-300 text-sm text-zinc-400">{side}</div>;
  }
  return (
    <div className="flex max-h-60 items-center justify-center rounded-md border border-zinc-200 bg-zinc-50">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={current} alt={`${label} ${side}`} className="max-h-60 w-full object-contain" onError={() => setIdx((i) => i + 1)} />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card p-4">
      <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-brand-800">{title}</h2>
      <div className="grid gap-3 sm:grid-cols-4">{children}</div>
    </section>
  );
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <div className={wide ? "sm:col-span-2" : ""}>
      <label className="label">{label}</label>
      {children}
    </div>
  );
}

function Checks({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col justify-end gap-1 text-sm">{children}</div>;
}
