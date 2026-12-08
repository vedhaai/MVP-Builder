/**
 * Local models through Ollama for autopilot. Ollama serves an Anthropic-compatible API, so Claude Code
 * runs against it with ANTHROPIC_BASE_URL; Codex has its own `--oss` mode. No key leaves the machine.
 * Endpoint shapes are from the Ollama docs (GET /api/tags) and unverified against a live run.
 */
import { createInterface } from "node:readline/promises";

export const DEFAULT_OLLAMA_HOST = "http://localhost:11434";

export interface OllamaModel {
  name: string;
  sizeBytes?: number;
}

/** Normalises OLLAMA_HOST-style values ("localhost:11434", "http://host:1234/") to a base URL without a trailing slash. */
export function ollamaHost(env: NodeJS.ProcessEnv = process.env, flag?: string): string {
  const raw = (flag ?? env["OLLAMA_HOST"] ?? DEFAULT_OLLAMA_HOST).trim();
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  return withScheme.replace(/\/+$/, "");
}

/** A warning when prompts, code (and a key, if any) would cross a network in clear text: plain http to anything but this computer. */
export function insecureHostWarning(host: string, hasKey = false): string | undefined {
  let url: URL;
  try {
    url = new URL(host);
  } catch {
    return undefined;
  }
  const name = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const local = name === "localhost" || name.endsWith(".localhost") || name === "::1" || /^127\.\d+\.\d+\.\d+$/.test(name);
  if (url.protocol !== "http:" || local) return undefined;
  return `Warning: ${host} is not this computer and does not use https, so your prompts and code${hasKey ? " and the API key" : ""} travel unencrypted. Use an https address, a VPN or an SSH tunnel.`;
}

export function parseTags(body: unknown): OllamaModel[] {
  const models = (body as { models?: unknown })?.models;
  if (!Array.isArray(models)) return [];
  return models
    .map((m): OllamaModel | undefined => {
      const name = (m as { name?: unknown })?.name;
      if (typeof name !== "string" || !name) return undefined;
      const size = (m as { size?: unknown }).size;
      return { name, ...(typeof size === "number" ? { sizeBytes: size } : {}) };
    })
    .filter((m): m is OllamaModel => m !== undefined);
}

export class OllamaAuthError extends Error {}

export async function listOllamaModels(host: string, fetchImpl: typeof fetch = fetch, apiKey?: string): Promise<OllamaModel[]> {
  let res: Response;
  try {
    res = await fetchImpl(`${host}/api/tags`, {
      signal: AbortSignal.timeout(8000),
      ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
    });
  } catch (e) {
    throw new Error(`Could not reach Ollama at ${host} (${(e as Error).message}). Start it with "ollama serve", or pass --ollama-host.`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new OllamaAuthError(`Ollama at ${host} wants an API key (answered ${res.status}). Pass --ollama-key <key> or set OLLAMA_API_KEY.`);
  }
  if (!res.ok) throw new Error(`Ollama at ${host} answered ${res.status} to /api/tags.`);
  const models = parseTags(await res.json());
  if (models.length === 0) throw new Error(`Ollama at ${host} has no models. Pull one first, for example: ollama pull qwen3-coder`);
  return models;
}

const gb = (b?: number) => (b === undefined ? "" : ` (${(b / 1e9).toFixed(1)} GB)`);

/** Resolves --ollama [model]: a named model must exist locally; no name means ask (needs a terminal). */
export async function chooseOllamaModel(
  models: OllamaModel[],
  wanted: string | undefined,
  ask: (question: string) => Promise<string> = defaultAsk,
  interactive = Boolean(process.stdin.isTTY),
  out: (line: string) => void = console.log,
): Promise<string> {
  if (wanted) {
    const hit = models.find((m) => m.name === wanted) ?? models.find((m) => m.name === `${wanted}:latest`);
    if (!hit) throw new Error(`Ollama has no model "${wanted}". Installed: ${models.map((m) => m.name).join(", ")}.`);
    return hit.name;
  }
  if (models.length === 1) return models[0]!.name;
  if (!interactive) throw new Error(`Pass --ollama <model> (no terminal to ask in). Installed: ${models.map((m) => m.name).join(", ")}.`);
  out("Local Ollama models:");
  models.forEach((m, i) => out(`  ${i + 1}. ${m.name}${gb(m.sizeBytes)}`));
  for (;;) {
    const a = (await ask(`Choose a model [1-${models.length}]: `)).trim();
    const n = Number(a);
    if (Number.isInteger(n) && n >= 1 && n <= models.length) return models[n - 1]!.name;
    const byName = models.find((m) => m.name === a);
    if (byName) return byName.name;
    out("Not a valid choice.");
  }
}

async function defaultAsk(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

export interface LocalModel {
  host: string;
  model: string;
  /** For a hosted Ollama behind a key; sent as a Bearer token and written into the Continue model block. */
  apiKey?: string;
}

/**
 * One call that gets the user from "I want my Ollama model" to a chosen model on a reachable server.
 * The address comes from the flag, then OLLAMA_HOST, else (in a terminal) it is asked, else localhost.
 * The key comes from the flag, then OLLAMA_API_KEY; if the server refuses without one, a terminal is asked.
 */
export async function connectOllama(opts: {
  flagHost?: string | undefined;
  flagKey?: string | undefined;
  wantedModel?: string | undefined;
  env?: NodeJS.ProcessEnv;
  ask?: (q: string) => Promise<string>;
  interactive?: boolean;
  fetchImpl?: typeof fetch;
  out?: (line: string) => void;
}): Promise<LocalModel> {
  const env = opts.env ?? process.env;
  const ask = opts.ask ?? defaultAsk;
  const interactive = opts.interactive ?? Boolean(process.stdin.isTTY);
  const out = opts.out ?? console.log;
  let typed: string | undefined;
  if (!opts.flagHost && !env["OLLAMA_HOST"] && interactive) {
    typed = (await ask(`Where is Ollama? Press Enter for this computer, or paste the server address [${DEFAULT_OLLAMA_HOST}]: `)).trim() || undefined;
  }
  const host = ollamaHost(env, opts.flagHost ?? typed);
  let apiKey = opts.flagKey ?? env["OLLAMA_API_KEY"] ?? undefined;
  let models: OllamaModel[];
  try {
    models = await listOllamaModels(host, opts.fetchImpl, apiKey);
  } catch (e) {
    if (!(e instanceof OllamaAuthError) || !interactive) throw e;
    apiKey = (await ask(`${host} needs an API key. Paste it (it is saved only in this workspace's Continue model file): `)).trim();
    models = await listOllamaModels(host, opts.fetchImpl, apiKey || undefined);
  }
  const warning = insecureHostWarning(host, Boolean(apiKey));
  if (warning) out(warning);
  const model = await chooseOllamaModel(models, opts.wantedModel, ask, interactive, out);
  return { host, model, ...(apiKey ? { apiKey } : {}) };
}

/** A Continue model block (.continue/models/*.yaml) for a local Ollama model. */
export function continueOllamaModel(l: LocalModel): string {
  return `name: MVPB local model
version: 1.0.0
schema: v1
models:
  - name: ${l.model}
    provider: ollama
    model: ${l.model}
    apiBase: ${l.host}${l.apiKey ? `
    apiKey: ${l.apiKey}` : ""}
    roles:
      - chat
      - edit
      - apply
    capabilities:
      - tool_use
`;
}

/** Env that points Claude Code at Ollama. Added after scrubbing: the token is a placeholder, not a login. */
export function claudeOllamaEnv(l: LocalModel): NodeJS.ProcessEnv {
  return { ANTHROPIC_BASE_URL: l.host, ANTHROPIC_AUTH_TOKEN: l.apiKey ?? "ollama", ANTHROPIC_API_KEY: "" };
}
