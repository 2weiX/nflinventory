// GET /api/export/sales: the signed-in user's sales as CSV. Listings have a different set of columns, so they get
// their own file from the same route: GET /api/export/sales?table=listings. Logic and tests: lib/exportData.ts.

import { userFromRequest } from "@/lib/ebayServer";
import { handleExport } from "@/lib/exportData";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const kind = new URL(req.url).searchParams.get("table") === "listings" ? "listings" : "sales";
  return handleExport(req, kind, { getUser: userFromRequest });
}
