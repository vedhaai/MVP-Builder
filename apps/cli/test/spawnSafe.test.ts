import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { claudeArgs } from "../src/claudeRunner.js";
import { codexArgs, geminiArgs } from "../src/headless.js";
import { launch, quoteForCmd, resolveLaunch } from "../src/spawnSafe.js";

const EVIL = `x" & calc & echo "%PATH%" | more ^ <con > out\nnext line`;

function run(file: string, args: string[], stdin?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = launch({ file, batch: false }, args, { cwd: ".", env: process.env, ...(stdin !== undefined ? { stdin } : {}) });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", reject);
    child.on("close", () => resolve(out));
  });
}

test("a real program gets the prompt exactly as written, with no shell", async () => {
  const out = await run(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", EVIL]);
  expect(JSON.parse(out)).toEqual([EVIL]);
});

test("stdin carries the prompt byte for byte", async () => {
  const out = await run(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], EVIL);
  expect(out).toBe(EVIL);
});

test("cmd.exe arguments with shell syntax are refused, plain ones are quoted", () => {
  for (const bad of ['a"b', "a&b", "a|b", "%PATH%", "a^b", "a<b", "a>b", "a\nb", "a!b"]) expect(() => quoteForCmd(bad)).toThrow(/refusing/);
  expect(quoteForCmd("Bash(mvpb *)")).toBe('"Bash(mvpb *)"');
  expect(quoteForCmd("./gradlew")).toBe('"./gradlew"');
});

test("a batch shim is never started without the prompt on stdin, and an unsafe argument stops it before anything runs", () => {
  expect(() => launch({ file: "claude.cmd", batch: true }, ["-p"], { cwd: ".", env: {} })).toThrow(/stdin/);
  expect(() => launch({ file: "claude.cmd", batch: true }, ["--model", 'a" & calc'], { cwd: ".", env: {}, stdin: "p" })).toThrow(/refusing/);
});

test("on Windows a .cmd shim on PATH is found and flagged as batch; a .exe is not", () => {
  const dir = mkdtempSync(join(tmpdir(), "mvpb-path-"));
  writeFileSync(join(dir, "shimmed.cmd"), "@echo off\r\n");
  writeFileSync(join(dir, "native.exe"), "");
  const env = { PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  expect(resolveLaunch("shimmed", env, "win32")).toEqual({ file: join(dir, "shimmed.cmd"), batch: true });
  expect(resolveLaunch("native", env, "win32")).toEqual({ file: join(dir, "native.exe"), batch: false });
  expect(resolveLaunch("missing", env, "win32")).toEqual({ file: "missing", batch: false });
  expect(resolveLaunch("claude", env, "linux")).toEqual({ file: "claude", batch: false });
});

test("the argument lists leave the prompt out on the stdin route and keep it otherwise", () => {
  expect(claudeArgs(EVIL, 3, "s.json")).toContain(EVIL);
  expect(claudeArgs(EVIL, 3, "s.json", undefined, true)).not.toContain(EVIL);
  expect(claudeArgs(EVIL, 3, "s.json", undefined, true).slice(0, 1)).toEqual(["-p"]);
  expect(codexArgs(EVIL).at(-1)).toBe(EVIL);
  expect(codexArgs(EVIL, undefined, true).at(-1)).toBe("-");
  expect(geminiArgs(EVIL)).toContain(EVIL);
  expect(geminiArgs(EVIL, true)).not.toContain(EVIL);
  for (const a of [...claudeArgs("p", 3, "C:\\Temp\\settings.json", "m:7b", true), ...codexArgs("p", "m:7b", true), ...geminiArgs("p", true)]) expect(() => quoteForCmd(a)).not.toThrow();
});
