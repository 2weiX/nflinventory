// GET /api/sheet: fetches a Google Sheet as CSV so a pasted link can be imported. Signed-in users only, only
// docs.google.com spreadsheet links, and the export is capped: without both this is an open relay that anyone
// can use to pull arbitrary-size files through the deployment.
// The sheet must be shared as "Anyone with the link can view".

export const MAX_SHEET_CSV_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

export type SheetDeps = {
  /** Resolves a Supabase access token to a user id, or null. */
  getUser: (token: string) => Promise<string | null>;
  fetch?: typeof fetch;
};

const text = (body: string, status: number, type = "text/plain; charset=utf-8") =>
  new Response(body, { status, headers: { "content-type": type } });

/** Reads at most `max` bytes of the body; null when it is longer. */
export async function readCapped(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function handleSheetRequest(req: Request, deps: SheetDeps): Promise<Response> {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const user = token ? await deps.getUser(token) : null;
  if (!user) return text("Sign in first.", 401);

  const link = new URL(req.url).searchParams.get("url") ?? "";
  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    return text("Not a valid link.", 400);
  }
  const m = parsed.pathname.match(/^\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (parsed.hostname !== "docs.google.com" || !m) {
    return text("Only Google Sheets links (docs.google.com/spreadsheets/…) are supported.", 400);
  }
  const gid = parsed.searchParams.get("gid") ?? parsed.hash.match(/gid=(\d+)/)?.[1] ?? "0";
  const exportUrl = `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv&gid=${encodeURIComponent(gid)}`;

  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(exportUrl, { redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    return text("Google did not answer in time. Try again.", 504);
  }
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !type.includes("text/csv")) {
    return text(
      "Couldn't read that sheet. In Google Sheets, click Share → General access → \"Anyone with the link\" (Viewer), then try again. Or download it as .csv/.xlsx and upload the file.",
      422,
    );
  }
  const csv = await readCapped(res, MAX_SHEET_CSV_BYTES);
  if (csv === null) return text(`That sheet is larger than ${MAX_SHEET_CSV_BYTES / 1024 / 1024} MB. Download it as a file and upload it instead, or split it.`, 413);
  return text(csv, 200, "text/csv; charset=utf-8");
}
