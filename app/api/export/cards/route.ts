// GET /api/export/cards: the signed-in user's whole cards table as CSV (all columns). Logic and tests: lib/exportData.ts.

import { userFromRequest } from "@/lib/ebayServer";
import { handleExport } from "@/lib/exportData";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return handleExport(req, "cards", { getUser: userFromRequest });
}
