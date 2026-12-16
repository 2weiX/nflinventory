export const money = (cents: number | null | undefined) =>
  cents === null || cents === undefined
    ? "—"
    : (cents / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" });

/** Strict dollars-to-cents parser for the UI edge. Accepts "12", "12.5", "12.50", ".5", "$12.50" and a
 * single European decimal group "12,50" (comma + exactly 2 digits, no dot). Everything else is null:
 * a blank string, a negative, more than 2 decimals, any comma next to a dot ("1,250.00"), thousands
 * commas ("1,250"), letters. A null here is a refusal, never "no price" - see moneyField. */
export const toCents = (v: string): number | null => {
  let s = v.trim();
  if (s.startsWith("$")) s = s.slice(1).trim();
  if (!s) return null;
  if (s.includes(",")) {
    if (s.includes(".") || !/^\d+,\d{2}$/.test(s)) return null;
    s = s.replace(",", ".");
  }
  if (!/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const cents = Number(whole || "0") * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
};

/** An optional money field: blank is "no value" (cents null), anything toCents rejects is `bad`, and the
 * caller must refuse the save with MONEY_HINT instead of storing it. */
export const moneyField = (v: string): { cents: number | null; bad: boolean } => {
  if (v.trim() === "") return { cents: null, bad: false };
  const cents = toCents(v);
  return { cents, bad: cents === null };
};

export const MONEY_HINT = "Enter a price like 12.50";

export const centsToInput = (c: number | null | undefined) => (c === null || c === undefined ? "" : (c / 100).toFixed(2));

/** Short description of a card's variant, e.g. "Gold Foil /50 · Auto (sticker) · Patch". */
export function variantLabel(c: {
  parallel: string | null;
  serial_to: number | null;
  serial_number: number | null;
  is_auto: boolean;
  auto_type: string | null;
  is_patch: boolean;
  is_rookie: boolean;
}) {
  const parts: string[] = [];
  const serial = c.serial_to ? (c.serial_number ? `${c.serial_number}/${c.serial_to}` : `/${c.serial_to}`) : "";
  const p = [c.parallel ?? (c.serial_to ? "" : "Base"), serial].filter(Boolean).join(" ");
  if (p) parts.push(p);
  if (c.is_rookie) parts.push("RC");
  if (c.is_auto) parts.push(c.auto_type === "on_card" ? "Auto (on-card)" : c.auto_type === "sticker" ? "Auto (sticker)" : "Auto");
  if (c.is_patch) parts.push("Patch");
  return parts.join(" · ");
}

/** eBay-style title, max 80 characters. */
export function ebayTitle(c: {
  year: number | null;
  brand: string | null;
  set_name: string | null;
  subset: string | null;
  player_names: string;
  card_number: string;
  parallel: string | null;
  serial_to: number | null;
  is_rookie: boolean;
  is_auto: boolean;
  is_patch: boolean;
  team: string | null;
}) {
  const core = [c.year, c.brand, c.set_name, c.subset, c.player_names].filter(Boolean);
  const bits = [
    ...core, `#${c.card_number}`,
    c.parallel, c.serial_to ? `/${c.serial_to}` : null,
    c.is_rookie ? "RC" : null, c.is_auto ? "Auto" : null, c.is_patch ? "Patch" : null, c.team,
  ].filter(Boolean);
  let t = bits.join(" ");
  // optional trailing parts go first; the player is never dropped (a too-long core is cut at 80 below)
  while (t.length > 80 && bits.length > core.length) {
    bits.pop();
    t = bits.join(" ");
  }
  return t.slice(0, 80);
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))].join("\n");
}

export function download(filename: string, content: string, type = "text/csv") {
  const blob = new Blob([content], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
