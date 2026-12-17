// One place that turns HARNESS_SCAN_URL into the harness MCP endpoint. The env var is documented as
// the FULL endpoint (https://<host>/cc/mcp), but a base URL works too: /mcp is appended exactly once.

/** The MCP URL for an env value: a value ending in /mcp (trailing slashes tolerated) is used as-is, any other gets /mcp appended. */
export function harnessMcpUrl(value: string): string {
  const base = value.trim().replace(/\/+$/, "");
  return /\/mcp$/.test(base) ? base : `${base}/mcp`;
}
