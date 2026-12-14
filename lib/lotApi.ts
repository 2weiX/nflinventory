// HTTP status for each DraftError code, shared by the /api/lots routes.
import type { DraftErrorCode } from "./ebayDraft.ts";

export const LOT_STATUS: Record<DraftErrorCode, number> = {
  not_configured: 503, not_connected: 409, not_found: 404, no_price: 422, no_grade: 422, ebay_error: 502, save_failed: 500, in_lot: 409,
};
