// OAuth protected-resource metadata (RFC 9728) for the MCP endpoint: points clients at Supabase Auth.

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  const supabase = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabase) return new Response("not configured", { status: 500 });
  return Response.json({
    resource: `${new URL(req.url).origin}/api/mcp`,
    authorization_servers: [`${supabase}/auth/v1`],
    bearer_methods_supported: ["header"],
  });
}
