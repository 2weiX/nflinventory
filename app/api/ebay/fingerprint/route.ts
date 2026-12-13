// Diagnostics for the eBay key mismatch: SHA-256 prefixes of the settings the
// running deployment actually sees. Hash prefixes of secrets - never values.
import { createHash } from "crypto";

export const dynamic = "force-dynamic";

export async function GET() {
  const fp = (name: string) => {
    const v = process.env[name];
    return v ? createHash("sha256").update(v).digest("hex").slice(0, 12) : "MISSING";
  };
  return Response.json({
    EBAY_TOKEN_ENCRYPTION_KEY: fp("EBAY_TOKEN_ENCRYPTION_KEY"),
    EBAY_CLIENT_ID: fp("EBAY_CLIENT_ID"),
    EBAY_CLIENT_SECRET: fp("EBAY_CLIENT_SECRET"),
    EBAY_RUNAME: fp("EBAY_RUNAME"),
  });
}
