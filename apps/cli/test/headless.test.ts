import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { PlainHeadless, headlessIds } from "../src/headless.js";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "mvpb-headless-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("requireApiKey names every accepted variable when none is set, and passes when one is", () => {
  for (const id of headlessIds) {
    expect(() => PlainHeadless.requireApiKey(id, {})).toThrow(/your own API key/);
  }
  expect(() => PlainHeadless.requireApiKey("codex", {})).toThrow(/OPENAI_API_KEY or CODEX_API_KEY/);
  expect(() => PlainHeadless.requireApiKey("codex", { OPENAI_API_KEY: "k" })).not.toThrow();
  expect(() => PlainHeadless.requireApiKey("gemini", { GEMINI_API_KEY: "k" })).not.toThrow();
  expect(() => PlainHeadless.requireApiKey("crewai", { GROQ_API_KEY: "k" })).not.toThrow();
});

test("a missing agent command is reported as a failed result, not a crash", async () => {
  const r = await new PlainHeadless("gemini", {}, "mvpb-no-such-agent-binary").run("hi", { cwd: dir, maxTurns: 1 });
  expect(r.ok).toBe(false);
  expect(r.error?.kind).toBeDefined();
});

test("a command that exits non-zero is classified from its output", async () => {
  // node rejects codex's flags, exits non-zero, and the message is classified like any agent failure.
  const r = await new PlainHeadless("codex", { ...process.env }, process.execPath).run("hi", { cwd: dir, maxTurns: 1 });
  expect(r.ok).toBe(false);
  expect(r.text.length).toBeGreaterThan(0);
  expect(r.error).toBeDefined();
});
