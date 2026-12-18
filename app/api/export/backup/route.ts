// GET /api/export/backup: one JSON file, { exported_at, version: 1, cards, sales, listings, value_history } for the
// signed-in user. The machine-readable backup. Logic and tests: lib/exportData.ts.

import { userFromRequest } from "@/lib/ebayServer";
import { handleExport } from "@/lib/exportData";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return handleExport(req, "backup", { getUser: userFromRequest });
}
