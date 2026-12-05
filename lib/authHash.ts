// Supabase redirects a bad or used auth link back with the error in the URL hash
// (#error=access_denied&error_code=otp_expired&error_description=...). Turn it into plain words.

export function authHashError(hash: string): string | null {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const code = p.get("error_code") ?? p.get("error");
  if (!code) return null;
  if (/expired|used|invalid|denied/i.test(`${code} ${p.get("error_description") ?? ""}`)) {
    return "The link expired or was already used - request a new one.";
  }
  return p.get("error_description") ?? "That link did not work - request a new one.";
}

/** Routes that render without a session (and without the nav bar). */
export const isPublicPath = (pathname: string) => pathname === "/login" || pathname === "/auth/reset";
