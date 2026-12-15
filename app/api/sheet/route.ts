// Fetches a Google Sheet as CSV, so a sheet can be imported by pasting its link. Signed-in users only;
// the logic and its tests live in lib/sheetRelay.ts.

import { userFromToken } from "@/lib/ebayServer";
import { handleSheetRequest } from "@/lib/sheetRelay";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return handleSheetRequest(req, { getUser: async (token) => (await userFromToken(token))?.userId ?? null });
}
