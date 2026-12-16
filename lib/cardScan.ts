// Photo scan (S15): provider-agnostic vision client. One image in, strict-JSON card fields out.
// Prompt discipline (strict JSON, "emit raw JSON", one firmer retry) and the Haiku-at-low-effort default
// are patterns borrowed from neonbinder/neonbinder-app (MIT, github.com/neonbinder/neonbinder-app),
// credited per the license note in docs/STORIES.md; the cardlister lineage (edvedafi/cardlister) likewise.
// Pure of Next and Supabase: fetch is injectable so tests never touch the network.

import { spawn, type SpawnOptions } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // Anthropic's per-image cap
export const MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export type Provider = "anthropic" | "openrouter" | "cli";

export type CardCandidate = {
  year?: number | null;
  brand?: string | null;
  set_name?: string | null;
  subset?: string | null;
  player_names?: string | null;
  card_number?: string | null;
  parallel?: string | null;
  serial_to?: number | null;    // the /N of a numbered parallel, e.g. 225 for /225
  serial_number?: number | null; // this copy's number, e.g. 5 for 05/25
  color?: string | null;        // the plain colour of the parallel: teal, red, orange
  insert_name?: string | null;  // the insert family: Ball of Duty, Destiny, Class Icons
  team?: string | null;         // the team as printed on the card or its back
  jersey_number?: string | null; // the number on the jersey, if visible
  side?: "front" | "back" | null; // which face of the card the photo shows
  is_rookie?: boolean | null;
  is_auto?: boolean | null;
  is_patch?: boolean | null;
  confidence?: number | null; // 0..1
  turns_ccw?: number | null;  // quarter-turns counterclockwise to stand the card upright (0 = already upright)
  text_words?: string[] | null; // up to ~12 significant words read on the image, upper case: the pairing evidence
};

export type ScanInput = { imageB64: string; mediaType: string; hint?: string };
export type ScanResult = { candidate: CardCandidate; provider: Provider; model: string };

export class ScanError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

export const DEFAULT_MODELS: Record<Provider, string> = {
  anthropic: "claude-haiku-5-5",
  openrouter: "z-ai/glm-5.3-flash",
  cli: "claude-haiku-5-5",
};

// No machine path in a public repo: the CLI is found on PATH unless SCAN_CLI_BIN names it (the harness sets that).
export const DEFAULT_CLI_BIN = "claude";
export const CLI_TIMEOUT_MS = 120_000;

export const SYSTEM_PROMPT = `You read photos of sports trading cards (American football) and report what is printed on them.
Reply with ONE JSON object and nothing else: no prose, no markdown, no code fence.
Keys: year (integer), brand (string), set_name (string), subset (string), player_names (string, several joined with " / "),
card_number (string, exactly as printed), parallel (string, colour or finish if visible), is_rookie (boolean), is_auto (boolean),
is_patch (boolean), serial_to (integer: the denominator of a printed serial, e.g. 225 for /225 or 25 for 05/25),
serial_number (integer: the numerator, e.g. 5 for 05/25), confidence (number 0 to 1, how sure you are of the whole reading),
turns_ccw (integer 0 to 3: how many quarter-turns COUNTERCLOCKWISE the photo must be rotated so the card stands upright;
0 when it is already upright), text_words (array of up to 12 significant words you can read on this image, UPPER CASE,
for example player names, college, team, stat or bio words; skip brand and set boilerplate such as TOPPS, CHROME, PANINI,
NFL; a back photo has many, a front photo few).
Rules: use null for any field you cannot read or are not sure of. NEVER invent or guess digits: a card number, year or
serial you cannot read clearly is null. Do not infer the set from the player alone.
is_patch is true ONLY when a fabric or logo patch is clearly visible in a window; a photo, a plain paper panel or
stat lines are NOT a patch. is_auto is true ONLY when a handwritten autograph is visible; a printed signature
graphic is NOT an auto. When unsure about either, answer false.`;

export const RETRY_REMINDER =
  "Your last reply was not valid JSON. Emit raw JSON only: a single object, starting with { and ending with }, no markdown, no commentary. Use null for anything you cannot read.";

const userText = (hint?: string) =>
  `Identify this card.${hint?.trim() ? ` The owner says: ${hint.trim().slice(0, 300)}.` : ""} Emit raw JSON only.`;

// --- parsing -----------------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const bool = (v: unknown) => (typeof v === "boolean" ? v : null);

/** Parses a model reply into a candidate. Tolerates a code fence or leading prose; throws on anything else. */
export function parseCandidate(text: string): CardCandidate {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object");
  const o = JSON.parse(t.slice(start, end + 1));
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("not an object");
  const year = typeof o.year === "number" ? o.year : typeof o.year === "string" && /^\d{4}$/.test(o.year.trim()) ? Number(o.year) : null;
  const cn = typeof o.card_number === "number" ? String(o.card_number) : str(o.card_number);
  const conf = typeof o.confidence === "number" && o.confidence >= 0 && o.confidence <= 1 ? o.confidence : null;
  const turns = typeof o.turns_ccw === "number" && Number.isInteger(o.turns_ccw) && o.turns_ccw >= 0 && o.turns_ccw <= 3 ? o.turns_ccw : null;
  const words = Array.isArray(o.text_words)
    ? o.text_words.filter((w: unknown): w is string => typeof w === "string" && w.trim().length > 0).map((w: string) => w.trim().toUpperCase()).slice(0, 12)
    : null;
  let serialTo: number | null = typeof o.serial_to === "number" && o.serial_to > 0 ? Math.trunc(o.serial_to) : null;
  const serialNumber = typeof o.serial_number === "number" && o.serial_number >= 0 ? Math.trunc(o.serial_number) : null;
  return {
    year: year && year >= 1900 && year <= 2100 ? Math.trunc(year) : null,
    brand: str(o.brand),
    set_name: str(o.set_name),
    subset: str(o.subset),
    player_names: Array.isArray(o.player_names) ? str(o.player_names.filter((p: unknown) => typeof p === "string").join(" / ")) : str(o.player_names),
    card_number: cn,
    parallel: (() => {
      // a fraction in parallel is a misfiled serial: lift it into serial_to
      let p = str(o.parallel);
      if (p) {
        const m = p.match(/\s*\/\s*(\d+)\s*$/);
        if (m && serialTo === null) serialTo = Number(m[1]);
        p = p.replace(/\s*\/\s*\d+\s*$/, "").trim() || null;
      }
      return p;
    })(),
    serial_to: serialTo,
    serial_number: serialNumber,
    color: str(o.color),
    insert_name: str(o.insert_name),
    team: str(o.team),
    jersey_number: str(o.jersey_number),
    side: o.side === "front" || o.side === "back" ? o.side : null,
    is_rookie: bool(o.is_rookie),
    is_auto: bool(o.is_auto),
    is_patch: bool(o.is_patch),
    confidence: conf,
    turns_ccw: turns,
    text_words: words,
  };
}

// --- input checks ------------------------------------------------------------------------------

/** Decoded size of a base64 string without decoding it. */
export function base64Bytes(b64: string): number {
  const clean = b64.replace(/\s/g, "");
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - pad;
}

export function checkImage(input: ScanInput): void {
  if (!(MEDIA_TYPES as readonly string[]).includes(input.mediaType)) throw new ScanError("Use a JPEG, PNG, WebP or GIF photo.", 400);
  if (!input.imageB64 || !/^[A-Za-z0-9+/=\s]+$/.test(input.imageB64)) throw new ScanError("That image could not be read.", 400);
  if (base64Bytes(input.imageB64) > MAX_IMAGE_BYTES) throw new ScanError("That photo is over 5 MB. Shrink it and try again.", 413);
}

// --- provider adapters -------------------------------------------------------------------------

type FetchFn = typeof fetch;
/** One model call. `reminder` is set on the retry. Returns the raw text reply. */
type Call = (input: ScanInput, reminder: boolean) => Promise<string>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POST with 429/5xx backoff (twice: 500 ms, 1 s). Throws ScanError in plain words. */
async function postJson(f: FetchFn, url: string, headers: Record<string, string>, body: unknown, who: string, delays = [500, 1000]) {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await f(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    } catch {
      throw new ScanError(`Could not reach ${who}. Try again.`, 502);
    }
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < delays.length) {
      await sleep(delays[attempt]);
      continue;
    }
    if (res.status === 401 || res.status === 403) throw new ScanError(`${who} rejected the API key.`, 502);
    if (res.status === 429) throw new ScanError(`${who} is rate-limiting us. Wait a minute and retry.`, 429);
    throw new ScanError(`${who} failed (HTTP ${res.status}).`, 502);
  }
}

export function anthropicCall(apiKey: string, model: string, f: FetchFn = fetch, delays?: number[]): Call {
  return async (input, reminder) => {
    const content: unknown[] = [
      { type: "image", source: { type: "base64", media_type: input.mediaType, data: input.imageB64 } },
      { type: "text", text: reminder ? `${userText(input.hint)}\n\n${RETRY_REMINDER}` : userText(input.hint) },
    ];
    const json = await postJson(
      f,
      "https://api.anthropic.com/v1/messages",
      { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      // neonbinder's finding, reproduced live (2026-12-01): with effort low the
      // model still emits a thinking block before the text block, and thinking
      // counts toward max_tokens - a 600 cap dies at max_tokens with no text.
      // 4096 is their runaway ceiling; billing is on tokens used, not the cap.
      { model, max_tokens: 4096, system: SYSTEM_PROMPT, output_config: { effort: "low" }, messages: [{ role: "user", content }] },
      "Anthropic",
      delays,
    );
    const blocks = Array.isArray(json?.content) ? json.content : [];
    return blocks.filter((b: { type?: string }) => b.type === "text").map((b: { text?: string }) => b.text ?? "").join("");
  };
}

export function openrouterCall(apiKey: string, model: string, f: FetchFn = fetch, delays?: number[]): Call {
  return async (input, reminder) => {
    const content = [
      { type: "image_url", image_url: { url: `data:${input.mediaType};base64,${input.imageB64}` } },
      { type: "text", text: reminder ? `${userText(input.hint)}\n\n${RETRY_REMINDER}` : userText(input.hint) },
    ];
    const json = await postJson(
      f,
      "https://openrouter.ai/api/v1/chat/completions",
      { authorization: `Bearer ${apiKey}` },
      { model, max_tokens: 600, temperature: 0, messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content }] },
      "OpenRouter",
      delays,
    );
    const c = json?.choices?.[0]?.message?.content;
    return typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? "").join("") : "";
  };
}

// --- cli adapter -------------------------------------------------------------------------------
// Harness-only: spawns the Claude CLI on the OAuth subscription seat (no API key, no per-call cost).
// The image goes in as a temp file the CLI reads with its Read tool; the file is removed afterwards.

export type ExecResult = { stdout: string };
/** Runs a program to completion. Injectable so tests never spawn a process. */
export type ExecFn = (
  file: string,
  args: string[],
  opts: { timeout: number; env: NodeJS.ProcessEnv; cwd: string; maxBuffer: number; onSpawn?: (pid: number | undefined) => void },
) => Promise<ExecResult>;

/**
 * The real exec. The child leads its own process group (spawn's `detached`; execFile silently drops that option,
 * so the group kill below would hit nothing), and on timeout or overflow the WHOLE group gets SIGKILL: a CLI
 * that ignores SIGTERM, or leaves children behind, cannot hang the call or outlive it. `onSpawn` hands the pid
 * to the caller's outer timer.
 */
export const defaultExec: ExecFn = (file, args, { onSpawn, timeout, env, cwd, maxBuffer }) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] }); // stdin closed: print mode must not wait on it
    onSpawn?.(child.pid);
    const killGroup = () => {
      try { process.kill(-child.pid!, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* already gone */ } }
    };
    let out = "";
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      settle();
    };
    const timer = setTimeout(() => {
      killGroup();
      finish(() => reject(Object.assign(new Error("cli timed out"), { killed: true })));
    }, timeout);
    child.stdout!.on("data", (d: Buffer) => {
      out += d;
      if (out.length > maxBuffer) {
        killGroup();
        finish(() => reject(new Error("cli output too large")));
      }
    });
    child.stderr!.resume(); // drained and dropped: a chatty CLI must not block on a full pipe
    child.on("error", (e) => finish(() => reject(e)));
    child.on("close", (code) => finish(() => (code === 0 ? resolve({ stdout: out }) : reject(Object.assign(new Error(`cli exited with code ${code}`), { code })))));
  });

/** Tools the CLI may use: Read, and only on the temp dir this adapter writes the image into. Everything else is denied. */
export const CLI_DISALLOWED_TOOLS = "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,Glob,Grep,Task,Agent,TodoWrite,SlashCommand,Skill";
export const cliAllowedTools = () => `Read(/${join(tmpdir(), "nflscan-*", "**")})`;

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

/** Secrets no spawned child (the CLI, the crop service) has any business seeing. */
export const CHILD_SECRET_VARS = ["ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "NFL_MCP_TOKEN", "EBAY_TOKEN_ENCRYPTION_KEY"] as const;

/** A copy of the environment for a child process, with the app's secrets removed. */
export function scrubbedEnv(env: Record<string, string | undefined> = process.env): NodeJS.ProcessEnv {
  const out = { ...env } as NodeJS.ProcessEnv;
  for (const k of CHILD_SECRET_VARS) delete out[k];
  return out;
}

/** The CLI must use the subscription: no API key (or any other app secret) in its env, and the print-mode env scrub on. */
export function cliEnv(env: Env = process.env): NodeJS.ProcessEnv {
  const out = scrubbedEnv(env);
  out.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = "1";
  return out;
}

/** Pulls the reply text out of `--output-format json`: { type: "result", is_error, result }. */
export function cliResultText(stdout: string): string {
  let env: { is_error?: boolean; result?: unknown };
  try {
    env = JSON.parse(stdout);
  } catch {
    throw new Error("cli output is not JSON");
  }
  if (!env || typeof env !== "object" || env.is_error || typeof env.result !== "string") {
    // a login/auth failure will not fix itself on a second spawn
    const text = typeof env?.result === "string" ? env.result : "";
    throw Object.assign(new Error("cli reported an error"), { permanent: env?.is_error === true && /log ?in|auth|credential|api key|401/i.test(text) });
  }
  return env.result.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}

export const CLI_KILL_GRACE_MS = 5_000;

/** Spawn failures a second try cannot fix: the binary is missing or not executable. */
export function isPermanentCliFailure(e: unknown): boolean {
  const o = e as { code?: unknown; permanent?: unknown } | null;
  return o?.permanent === true || o?.code === "ENOENT" || o?.code === "EACCES";
}

/**
 * Removes nflscan-* / nflsheet-* temp dirs a crashed or killed process left behind. Only dirs older than `maxAgeMs`
 * go, so a scan running in another process is never touched. Best effort; returns how many were removed.
 */
export async function sweepStaleTmp(dir: string = tmpdir(), maxAgeMs = 60 * 60_000, now = Date.now()): Promise<number> {
  let removed = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!/^nfl(scan|sheet)-/.test(name)) continue;
    try {
      const full = join(dir, name);
      if (now - (await stat(full)).mtimeMs < maxAgeMs) continue;
      await rm(full, { recursive: true, force: true });
      removed++;
    } catch { /* gone already, or not ours to remove */ }
  }
  return removed;
}

let swept = false;
/** The startup sweep, run once per process on the first scan that spawns something. */
export function sweepStaleTmpOnce(): void {
  if (swept) return;
  swept = true;
  void sweepStaleTmp();
}

export function cliCall(model: string, exec: ExecFn = defaultExec, env: Env = process.env, timeoutMs = CLI_TIMEOUT_MS, graceMs = CLI_KILL_GRACE_MS): Call {
  return async (input, reminder) => {
    sweepStaleTmpOnce();
    const dir = await mkdtemp(join(tmpdir(), "nflscan-"));
    try {
      const path = join(dir, `card.${EXT[input.mediaType] ?? "jpg"}`);
      await writeFile(path, Buffer.from(input.imageB64.replace(/\s/g, ""), "base64"));
      // No owner hint here: the image is the input, and free text steers a model that can read files.
      const prompt = `${SYSTEM_PROMPT}\n\nRead the image ${path} and identify this card. Emit raw JSON only.${reminder ? `\n\n${RETRY_REMINDER}` : ""}`;
      const args = ["-p", prompt, "--model", model, "--allowedTools", cliAllowedTools(), "--disallowedTools", CLI_DISALLOWED_TOOLS, "--strict-mcp-config", "--output-format", "json"];
      const bin = env.SCAN_CLI_BIN?.trim() || DEFAULT_CLI_BIN;
      for (let attempt = 0; ; attempt++) {
        let pid: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const opts = { timeout: timeoutMs, env: cliEnv(env), cwd: dir, maxBuffer: 10 * 1024 * 1024, onSpawn: (p: number | undefined) => { pid = p; } };
        // Backstop for the exec timeout: when the process never settles, kill its group and give up.
        const backstop = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            if (pid) try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ }
            reject(Object.assign(new Error("cli did not exit in time"), { killed: true }));
          }, timeoutMs + graceMs);
        });
        try {
          return cliResultText((await Promise.race([exec(bin, args, opts), backstop])).stdout);
        } catch (e) {
          const timedOut = (e as { killed?: boolean })?.killed === true;
          // the exec kills on timeout; make sure nothing in the group outlives the call.
          if (pid) try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ }
          // non-zero exit or bad envelope: one retry; a timeout, a missing binary and an auth failure are not retried
          if (attempt === 0 && !timedOut && !isPermanentCliFailure(e)) continue;
          throw new ScanError(
            timedOut ? "The Claude CLI took too long to read that photo. Try again." : "The Claude CLI could not read that photo. Check that claude is installed and logged in on the harness.",
            502,
          );
        } finally {
          clearTimeout(timer);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

// --- shared parse + retry ----------------------------------------------------------------------

/** Calls the model, parses the reply; on a parse failure asks once more with the firmer reminder. */
export async function scanWith(call: Call, input: ScanInput): Promise<CardCandidate> {
  checkImage(input);
  let text = await call(input, false);
  try {
    return parseCandidate(text);
  } catch {
    text = await call(input, true);
    try {
      return parseCandidate(text);
    } catch {
      throw new ScanError("The model did not return a readable answer for that photo. Try a clearer one or enter the card by hand.", 502);
    }
  }
}

export type Env = Record<string, string | undefined>;

export function resolveProvider(env: Env = process.env): { provider: Provider; model: string; apiKey: string } {
  const provider = (env.SCAN_PROVIDER?.trim() || "anthropic") as Provider;
  if (provider !== "anthropic" && provider !== "openrouter" && provider !== "cli") throw new ScanError("SCAN_PROVIDER must be anthropic, openrouter or cli.", 500);
  if (provider === "cli") return { provider, model: env.SCAN_MODEL_CLI?.trim() || DEFAULT_MODELS.cli, apiKey: "" };
  const apiKey = provider === "anthropic" ? env.ANTHROPIC_API_KEY : env.OPENROUTER_API_KEY;
  if (!apiKey) throw new ScanError(`Photo scan is not set up: ${provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENROUTER_API_KEY"} is missing.`, 503);
  const model = (provider === "anthropic" ? env.SCAN_MODEL_ANTHROPIC : env.SCAN_MODEL_OPENROUTER)?.trim() || DEFAULT_MODELS[provider];
  return { provider, model, apiKey };
}

/** Scans one photo with the provider chosen by env. Never writes anywhere. */
export async function scanCard(input: ScanInput, env: Env = process.env, f: FetchFn = fetch, exec: ExecFn = defaultExec): Promise<ScanResult> {
  checkImage(input);
  const { provider, model, apiKey } = resolveProvider(env);
  const call = provider === "anthropic" ? anthropicCall(apiKey, model, f) : provider === "cli" ? cliCall(model, exec, env) : openrouterCall(apiKey, model, f);
  return { candidate: await scanWith(call, input), provider, model };
}
