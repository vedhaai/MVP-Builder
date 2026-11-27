import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { VERSION, buildProgram } from "../src/program.js";

test("program reports its version", () => {
  expect(buildProgram().version()).toBe(VERSION);
});

test("built binary prints the version", () => {
  const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  const out = execFileSync(process.execPath, [bin, "--version"]).toString().trim();
  expect(out).toBe(VERSION);
});

test("the version is the one in package.json", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  expect(VERSION).toBe(pkg.version);
  expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
});
