import { describe, expect, it } from "vitest";
import { chooseOllamaModel, claudeOllamaEnv, connectOllama, continueOllamaModel, insecureHostWarning, listOllamaModels, ollamaHost, parseTags } from "../src/ollama.js";
import { claudeArgs } from "../src/claudeRunner.js";
import { codexArgs } from "../src/headless.js";

const models = [{ name: "qwen3-coder:latest", sizeBytes: 19e9 }, { name: "llama3.2:3b" }];

describe("ollama", () => {
  it("normalises the host", () => {
    expect(ollamaHost({}, undefined)).toBe("http://localhost:11434");
    expect(ollamaHost({ OLLAMA_HOST: "box:1234/" })).toBe("http://box:1234");
    expect(ollamaHost({ OLLAMA_HOST: "x" }, "https://h.example/")).toBe("https://h.example");
  });

  it("parses /api/tags defensively", () => {
    expect(parseTags({ models: [{ name: "a", size: 5 }, { nope: 1 }, { name: "" }] })).toEqual([{ name: "a", sizeBytes: 5 }]);
    expect(parseTags(null)).toEqual([]);
  });

  it("lists models and explains an unreachable or empty server", async () => {
    const ok = (async () => new Response(JSON.stringify({ models: [{ name: "m" }] }))) as typeof fetch;
    expect(await listOllamaModels("http://h", ok)).toEqual([{ name: "m" }]);
    const down = (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch;
    await expect(listOllamaModels("http://h", down)).rejects.toThrow(/ollama serve/);
    const empty = (async () => new Response(JSON.stringify({ models: [] }))) as typeof fetch;
    await expect(listOllamaModels("http://h", empty)).rejects.toThrow(/ollama pull/);
  });

  it("chooses a named, single, or asked-for model", async () => {
    const quiet = () => {};
    expect(await chooseOllamaModel(models, "qwen3-coder", async () => "", false, quiet)).toBe("qwen3-coder:latest");
    await expect(chooseOllamaModel(models, "nope", async () => "", false, quiet)).rejects.toThrow(/Installed/);
    expect(await chooseOllamaModel([models[1]!], undefined, async () => "", false, quiet)).toBe("llama3.2:3b");
    await expect(chooseOllamaModel(models, undefined, async () => "", false, quiet)).rejects.toThrow(/--ollama <model>/);
    const answers = ["9", "2"];
    expect(await chooseOllamaModel(models, undefined, async () => answers.shift()!, true, quiet)).toBe("llama3.2:3b");
  });

  it("points Claude Code and Codex at the local model", () => {
    expect(claudeOllamaEnv({ host: "http://h", model: "m" })).toEqual({ ANTHROPIC_BASE_URL: "http://h", ANTHROPIC_AUTH_TOKEN: "ollama", ANTHROPIC_API_KEY: "" });
    expect(claudeArgs("p", 3, "s.json", "m").slice(0, 2)).toEqual(["--model", "m"]);
    expect(claudeArgs("p", 3, "s.json")).not.toContain("--model");
    expect(codexArgs("p", "m")).toEqual(expect.arrayContaining(["--oss", "--local-provider", "ollama", "-m", "m"]));
    expect(codexArgs("p")).not.toContain("--oss");
  });
});

describe("insecure host warning", () => {
  it("warns for plain http to another machine, not for this computer or https", () => {
    for (const ok of ["http://localhost:11434", "http://127.0.0.1:11434", "http://[::1]:11434", "https://ollama.example.com", "not a url"]) expect(insecureHostWarning(ok)).toBeUndefined();
    expect(insecureHostWarning("http://box:11434")).toMatch(/unencrypted/);
    expect(insecureHostWarning("http://10.0.0.5:11434", true)).toMatch(/API key/);
  });
});

describe("init --ollama", () => {
  it("writes the local model into Claude Code's local settings and keeps existing ones", async () => {
    const { mkdtempSync, readFileSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { initWorkspace } = await import("../src/init.js");
    const dir = mkdtempSync(join(tmpdir(), "mvpb-ollama-"));
    initWorkspace(dir, "claude");
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude", "settings.local.json"), JSON.stringify({ theme: "x", env: { KEEP: "1" } }));
    initWorkspace(dir, "claude", { host: "http://h:1", model: "m:7b" });
    const s = JSON.parse(readFileSync(join(dir, ".claude", "settings.local.json"), "utf8"));
    expect(s.theme).toBe("x");
    expect(s.env).toEqual({ KEEP: "1", ANTHROPIC_BASE_URL: "http://h:1", ANTHROPIC_AUTH_TOKEN: "ollama", ANTHROPIC_API_KEY: "", ANTHROPIC_MODEL: "m:7b" });
  });
});

describe("connectOllama (hosted server)", () => {
  const tags = (names: string[]) => JSON.stringify({ models: names.map((name) => ({ name })) });
  const keyed = (async (_u: unknown, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string> | undefined)?.["Authorization"];
    return auth === "Bearer secret" ? new Response(tags(["big:30b"])) : new Response("no", { status: 401 });
  }) as typeof fetch;
  const quiet = () => {};

  it("flags give host and key with no questions", async () => {
    const l = await connectOllama({ flagHost: "https://h.example/", flagKey: "secret", env: {}, interactive: false, fetchImpl: keyed, out: quiet });
    expect(l).toEqual({ host: "https://h.example", model: "big:30b", apiKey: "secret" });
  });

  it("the key can come from OLLAMA_API_KEY and the host from OLLAMA_HOST", async () => {
    const l = await connectOllama({ env: { OLLAMA_HOST: "box:1", OLLAMA_API_KEY: "secret" }, interactive: false, fetchImpl: keyed, out: quiet });
    expect(l.host).toBe("http://box:1");
    expect(l.apiKey).toBe("secret");
  });

  it("in a terminal it asks for the address, and for a key when the server refuses", async () => {
    const answers = ["https://h.example", "secret"];
    const asked: string[] = [];
    const l = await connectOllama({ env: {}, interactive: true, fetchImpl: keyed, out: quiet, ask: async (q) => (asked.push(q), answers.shift()!) });
    expect(l).toEqual({ host: "https://h.example", model: "big:30b", apiKey: "secret" });
    expect(asked).toHaveLength(2);
  });

  it("without a terminal a refused key is a clear error", async () => {
    await expect(connectOllama({ flagHost: "https://h", env: {}, interactive: false, fetchImpl: keyed, out: quiet })).rejects.toThrow(/--ollama-key/);
  });

  it("the key goes into the Continue block and the Claude token", () => {
    expect(continueOllamaModel({ host: "https://h", model: "m", apiKey: "k" })).toContain("apiKey: k");
    expect(continueOllamaModel({ host: "https://h", model: "m" })).not.toContain("apiKey");
    expect(claudeOllamaEnv({ host: "https://h", model: "m", apiKey: "k" })["ANTHROPIC_AUTH_TOKEN"]).toBe("k");
  });
});
