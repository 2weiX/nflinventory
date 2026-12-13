-- The eBay MCP on the harness reads the stored grants (encrypted) to serve
-- listing reads and price edits. Without this policy the role sees no rows
-- (the own-rows RLS policy needs a user GUC the MCP does not have for other
-- sellers). The tokens stay encrypted; decryption needs the app's key.
create policy "mcp reads grants"
  on ebay_tokens for select
  to nfl_mcp
  using (true);
