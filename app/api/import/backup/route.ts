// POST /api/import/backup: restores a file written by /api/export/backup into the signed-in user's inventory, or refuses
// entirely when any row already exists. Logic and tests: lib/backupRestore.ts.

import { userFromRequest } from "@/lib/ebayServer";
import { handleRestore } from "@/lib/backupRestore";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handleRestore(req, { getUser: userFromRequest });
}
