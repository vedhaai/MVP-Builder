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

export async function listOllamaModels(host: string, fetchImpl: typeof fetch = fetch): Promise<OllamaModel[]> {
  let res: Response;
  try {
    res = await fetchImpl(`${host}/api/tags`, { signal: AbortSignal.timeout(5000) });
  } catch (e) {
    throw new Error(`Could not reach Ollama at ${host} (${(e as Error).message}). Start it with "ollama serve", or pass --ollama-host.`);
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
    apiBase: ${l.host}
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
  return { ANTHROPIC_BASE_URL: l.host, ANTHROPIC_AUTH_TOKEN: "ollama", ANTHROPIC_API_KEY: "" };
}
