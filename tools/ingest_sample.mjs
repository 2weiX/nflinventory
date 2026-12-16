// Posts a sample priced board to the ingest endpoint and shows the queue: the S16 end-to-end check (docs/INGEST.md).
//   APP=http://localhost:3000 INGEST_TOKEN=... node tools/ingest_sample.mjs [break_id]
// Paste the same break id as a link on /boards first: the request shows "waiting", and after this push the board is priced.
const APP = (process.env.APP ?? "http://localhost:3000").replace(/\/$/, "");
const token = process.env.INGEST_TOKEN;
if (!token) { console.error("Set INGEST_TOKEN (the same value as the server's)."); process.exit(2); }
const breakId = process.argv[2] ?? "sample-6155252";
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

const spot = (name, kind, ask, room, card, bid) => ({
  name, kind, ask_cents: ask, sold_cents: null, room_cents: room, room_n: 27, card_cents: card, card_coverage: card === null ? null : 0.62, max_bid_cents: bid,
});
const payload = {
  version: 1,
  boards: [{
    break_id: breakId, url: `https://www.whatnot.com/live/${breakId}`, seller: "sample-seller", title: "SAMPLE 2026 Topps Inception hobby, pick your team",
    product: "2026 Topps Inception", box_kind: "hobby", boxes: 4, mechanic: "list", currency: "EUR", starts_at: new Date(Date.now() + 3_600_000).toISOString(),
    sold_out: false, box_cost_cents: 21900, model: "sample", priced_at: new Date().toISOString(), status: "scheduled", volatile: false, classification: "hand-veto", discount: 0.2,
    spots: [
      spot("Las Vegas Raiders", "team", 3100, 2850, 2400, 2400),
      spot("Las Vegas Raiders", "team-player", 1800, 1500, 1900, 1700),
      spot("Kansas City Chiefs", "team", 5200, 4800, 4100, 4100),
      spot("Blank", "blank", 900, 800, null, null),
    ],
  }],
};

const call = async (method, path, body) => {
  const res = await fetch(`${APP}${path}`, { method, headers, body: body && JSON.stringify(body) });
  console.log(method, path, "->", res.status, await res.text());
  return res.status;
};
await call("GET", "/api/ingest/requests");
const s1 = await call("POST", "/api/ingest/boards", payload);
const s2 = await call("POST", "/api/ingest/boards", payload); // idempotent: still ONE board with 4 spots
await call("GET", "/api/ingest/requests");
process.exit(s1 === 200 && s2 === 200 ? 0 : 1);
