import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { CODEX_SPEC, GEMINI_SPEC, findAgentBinary } from "../src/agentBinary.js";
import { PlainHeadless } from "../src/headless.js";

let home: string;
beforeEach(() => (home = mkdtempSync(join(tmpdir(), "mvpb-bin-"))));
afterEach(() => rmSync(home, { recursive: true, force: true }));
const touch = (...parts: string[]) => {
  const p = join(home, ...parts);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, "x");
  return p;
};
const env = () => ({ PATH: join(home, "empty"), PATHEXT: ".EXE;.CMD", APPDATA: join(home, "AppData", "Roaming") });

test("codex: finds the program inside the editor extension, however deep, newest version", () => {
  touch(".vscode", "extensions", "openai.chatgpt-0.4.9-win32-x64", "bin", "windows-x86_64", "codex.exe");
  const newest = touch(".vscode", "extensions", "openai.chatgpt-0.10.2-win32-x64", "bin", "windows-x86_64", "codex.exe");
  expect(findAgentBinary(CODEX_SPEC, env(), "win32", home)).toBe(newest);
});

test("codex and gemini: a global npm install is found when its folder is not on PATH", () => {
  const codex = touch("AppData", "Roaming", "npm", "codex.cmd");
  const gemini = touch("AppData", "Roaming", "npm", "gemini.cmd");
  expect(findAgentBinary(CODEX_SPEC, env(), "win32", home)).toBe(codex);
  expect(findAgentBinary(GEMINI_SPEC, env(), "win32", home)).toBe(gemini);
});

test("an override variable wins, the program on PATH stays a plain name, and nothing found stays a plain name", () => {
  const mine = touch("mine", "codex.exe");
  expect(findAgentBinary(CODEX_SPEC, { ...env(), MVPB_CODEX_PATH: mine }, "win32", home)).toBe(mine);
  const dir = join(home, "bin");
  touch("bin", "gemini.exe");
  expect(findAgentBinary(GEMINI_SPEC, { PATH: dir, PATHEXT: ".EXE" }, "win32", home)).toBe("gemini");
  expect(findAgentBinary(GEMINI_SPEC, env(), "win32", join(home, "nowhere"))).toBe("gemini");
});

test("it never searches into node_modules, and a different agent's extension is ignored", () => {
  touch(".vscode", "extensions", "openai.chatgpt-1.0.0", "node_modules", "x", "codex.exe");
  touch(".vscode", "extensions", "anthropic.claude-code-2.0.0", "codex.exe");
  expect(findAgentBinary(CODEX_SPEC, env(), "win32", home)).toBe("codex");
});

test("a Codex or Gemini start failure says where it looked and names the override", async () => {
  for (const [id, v] of [["codex", "MVPB_CODEX_PATH"], ["gemini", "MVPB_GEMINI_PATH"]] as const) {
    const r = await new PlainHeadless(id, { PATH: "" }, "definitely-not-a-real-command-mvpb").run("x", { cwd: ".", maxTurns: 1 });
    expect(r.ok).toBe(false);
    expect(r.error?.kind === "failed" && r.error.message, id).toContain(v);
  }
});
