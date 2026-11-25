import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { newState, saveState } from "@mvpb/core";
import { buildProgram } from "../src/program.js";
import { put, validSpec } from "./fixtures.js";

let root: string;
let lines: string[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mvpb-cli-"));
  lines = [];
  process.exitCode = undefined;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  process.exitCode = undefined;
});

const run = (...args: string[]) =>
  buildProgram({ root, out: (l) => lines.push(l) }).parseAsync(["node", "mvpb", ...args]);

test("next / done / status walk the first step", async () => {
  saveState(root, newState("b1"));

  await run("next", "--json");
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({ kind: "step", step: "intake" });

  await run("done", "intake");
  expect(process.exitCode).toBe(1);
  expect(lines.at(-1)).toContain("Missing");
  process.exitCode = undefined;

  put(root, ".mvpb/draft/requirement.md", "Build a tracker.");
  put(root, ".mvpb/draft/product-spec.json", validSpec);
  await run("done", "intake");
  expect(lines.at(-1)).toBe("OK. Next: plan");

  await run("status");
  expect(lines.at(-1)).toContain("step plan");
});

test("commands fail clearly outside a build", async () => {
  await expect(run("status")).rejects.toThrow(/mvpb init/);
});
