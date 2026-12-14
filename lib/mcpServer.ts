// Minimal MCP server over Streamable HTTP, stateless (JSON-RPC 2.0, one JSON reply per POST).
// Handles initialize, ping, tools/list and tools/call, which is all the inventory connector needs.

import type { SupabaseClient } from "@supabase/supabase-js";
import { TOOLS, ToolError, callTool } from "./mcpTools.ts";

export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "nflinventory", version: "0.1.0" };

type Id = string | number | null;
export type RpcResponse = { jsonrpc: "2.0"; id: Id; result: unknown } | { jsonrpc: "2.0"; id: Id; error: { code: number; message: string } };

const err = (id: Id, code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

/** Returns the reply, or null for notifications and responses (which get no reply). */
export async function handleMessage(msg: unknown, db: SupabaseClient): Promise<RpcResponse | null> {
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return err(null, -32600, "Invalid request");
  const m = msg as { id?: Id; method?: unknown; params?: Record<string, unknown> };
  if (typeof m.method !== "string") return m.id === undefined ? null : err(m.id, -32600, "Invalid request");
  if (m.id === undefined) return null; // notification, e.g. notifications/initialized
  const id = m.id;
  const params = m.params ?? {};

  switch (m.method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const version = typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return { jsonrpc: "2.0", id, result: { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO } };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) })) } };
    case "tools/call": {
      if (typeof params.name !== "string") return err(id, -32602, "tools/call needs a tool name");
      if (!TOOLS.some((t) => t.name === params.name)) return err(id, -32602, `Unknown tool: ${params.name}`);
      try {
        const out = await callTool(params.name, params.arguments, db);
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out } };
      } catch (e) {
        // Bad input and database errors are tool results Claude can read and react to, not protocol errors.
        if (!(e instanceof ToolError)) console.error(`tool ${params.name} failed:`, e); // the generic answer below hides the cause: log it
        const message = e instanceof ToolError ? e.message : "Something went wrong running the tool";
        return { jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: message }] } };
      }
    }
    default:
      return err(id, -32601, `Method not found: ${m.method}`);
  }
}
