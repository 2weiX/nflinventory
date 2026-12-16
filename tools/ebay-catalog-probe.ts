// S12 probe: does production Catalog search answer, and with which token kind?
//   node tools/ebay-catalog-probe.ts "2025 Topps Chrome Caleb Williams"
// Always runs the application (client-credentials) token. Set EBAY_USER_ACCESS_TOKEN to also try a user token.
// Reads EBAY_PROD_APP_ID / EBAY_PROD_CERT_ID from the environment; prints status + a body excerpt, never a secret.

const q = process.argv[2] ?? "2025 Topps Chrome Caleb Williams";
const id = process.env.EBAY_PROD_APP_ID, secret = process.env.EBAY_PROD_CERT_ID;
if (!id || !secret) throw new Error("EBAY_PROD_APP_ID / EBAY_PROD_CERT_ID not set");

const res = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
  body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }),
});
const tok = (await res.json()) as { access_token?: string; error_description?: string };
console.log("app token:", res.status, tok.access_token ? "minted" : tok.error_description);

async function search(label: string, token: string) {
  const url = `https://api.ebay.com/commerce/catalog/v1_beta/product_summary/search?q=${encodeURIComponent(q)}&limit=3`;
  const r = await fetch(url, { headers: { authorization: `Bearer ${token}`, "x-ebay-c-marketplace-id": "EBAY_US" } });
  console.log(`${label}: HTTP ${r.status}`, (await r.text()).slice(0, 1500));
}
if (tok.access_token) await search("catalog search with APP token", tok.access_token);
if (process.env.EBAY_USER_ACCESS_TOKEN) await search("catalog search with USER token", process.env.EBAY_USER_ACCESS_TOKEN);
