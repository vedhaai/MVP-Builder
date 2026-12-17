import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { loadState } from "@mvpb/core";
import { buildProgram } from "../src/program.js";
import { DRAFT, put, validPlan, validSpec } from "./fixtures.js";

let root: string;
let lines: string[];
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "mvpb-m3-"));
  lines = [];
  process.exitCode = undefined;
  await run("init");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  process.exitCode = undefined;
});

const run = (...args: string[]) => runWith(undefined, ...args);
const runWith = (ask: ((p: string) => Promise<string | undefined>) | undefined, ...args: string[]) =>
  buildProgram({ root, out: (l) => lines.push(l), ...(ask ? { ask } : {}) }).parseAsync([
    "node",
    "mvpb",
    ...args,
  ]);
const last = () => lines.at(-1)!;

async function intakeAndPlan() {
  put(root, `${DRAFT}/requirement.md`, "Build a team task tracker.");
  put(root, `${DRAFT}/product-spec.json`, validSpec);
  await run("done", "intake");
  put(root, `${DRAFT}/plan.json`, validPlan);
  await run("done", "plan");
}

test("intake rejects a spec that fails the schema, with readable errors", async () => {
  put(root, `${DRAFT}/requirement.md`, "x");
  put(root, `${DRAFT}/product-spec.json`, { name: "x" });
  await run("done", "intake");
  expect(process.exitCode).toBe(1);
  expect(last()).toContain("Invalid output");
  expect(last()).toContain("summary");
});

test("a failed intake check tells the agent how to get a valid example, and next carries a hint", async () => {
  put(root, `${DRAFT}/requirement.md`, "x");
  put(root, `${DRAFT}/product-spec.json`, { name: "x" });
  await run("done", "intake");
  expect(last()).toContain("mvpb schema product-spec --example");
  lines.length = 0;
  await run("next", "--json");
  const step = JSON.parse(lines.join("\n")) as { step: string; hint?: string };
  expect(step.step).toBe("intake");
  expect(step.hint).toContain("mvpb schema product-spec --example");
});

test("intake accepts files saved as UTF-16 (a common result of shell redirects on Windows)", async () => {
  const utf16 = (s: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, "utf16le")]);
  mkdirSync(join(root, DRAFT), { recursive: true });
  writeFileSync(join(root, DRAFT, "requirement.md"), utf16("Build a team task tracker."));
  writeFileSync(join(root, DRAFT, "product-spec.json"), utf16(JSON.stringify(validSpec)));
  await run("done", "intake");
  expect(process.exitCode).toBeUndefined();
  expect(loadState(root).step).toBe("plan");
});

test("mvpb schema --example prints a valid starting file", async () => {
  await run("schema", "product-spec", "--example");
  expect(JSON.parse(last()).requirements[0].id).toBe("R1");
  lines.length = 0;
  await run("schema", "plan", "--example");
  expect(JSON.parse(last()).features[0].id).toBe("F1");
});

test("intake rejects a page that uses an undeclared role, and an empty requirement.md", async () => {
  put(root, `${DRAFT}/requirement.md`, "   ");
  put(root, `${DRAFT}/product-spec.json`, {
    ...validSpec,
    pages: [{ name: "Board", description: "x", roles: ["ghost"] }],
  });
  await run("done", "intake");
  expect(last()).toContain('unknown role "ghost"');
  expect(last()).toContain("requirement.md is empty");
});

test("plan must cover every requirement and cite real IDs", async () => {
  put(root, `${DRAFT}/requirement.md`, "Build it.");
  put(root, `${DRAFT}/product-spec.json`, validSpec);
  await run("done", "intake");

  put(root, `${DRAFT}/plan.json`, {
    ...validPlan,
    features: [{ id: "F1", title: "Tasks", description: "", requirementIds: ["R1", "R9"] }],
    epics: [{ id: "E1", title: "Core", featureIds: ["F1"] }],
    phases: [{ name: "MVP", epicIds: ["E1"] }],
  });
  process.exitCode = undefined;
  await run("done", "plan");
  expect(process.exitCode).toBe(1);
  expect(last()).toContain("unknown requirement R9");
  expect(last()).toContain("requirement R2 is not covered");
});

test("agents cannot approve: done refuses, and approve needs a terminal", async () => {
  await intakeAndPlan();
  expect(loadState(root).step).toBe("approve");

  process.exitCode = undefined;
  await run("done", "approve");
  expect(process.exitCode).toBe(1);
  expect(last()).toContain("mvpb approve");

  process.exitCode = undefined;
  await run("approve"); // no ctx.ask and no TTY under vitest
  expect(process.exitCode).toBe(1);
  expect(last()).toContain("interactive terminal");
  expect(loadState(root).step).toBe("approve");
});

test("user approval: wrong answer declines; 'approve' records a hash and advances", async () => {
  await intakeAndPlan();

  process.exitCode = undefined;
  await runWith(async () => "yes please", "approve");
  expect(last()).toBe("Not approved.");
  expect(loadState(root).step).toBe("approve");

  process.exitCode = undefined;
  await runWith(async () => "approve", "approve");
  expect(last()).toContain("Approved. Next: setup");
  const s = loadState(root);
  expect(s.step).toBe("setup");
  expect(s.approvals["approve"]!.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(lines.join("\n")).toContain("Team Task Tracker");
  expect(lines.join("\n")).toContain("F1 Tasks [R1:must]");
});

test("editing the plan after approval is caught by verify and blocks next", async () => {
  await intakeAndPlan();
  await runWith(async () => "approve", "approve");

  process.exitCode = undefined;
  await run("verify");
  expect(process.exitCode).toBeUndefined();

  writeFileSync(join(root, DRAFT, "plan.json"), "{}");
  await run("verify");
  expect(process.exitCode).toBe(1);
  expect(last()).toContain("approved files changed after approval");

  process.exitCode = undefined;
  await run("next", "--json");
  expect(JSON.parse(last())).toMatchObject({ kind: "verify-failed" });
});

test("mvpb approve lets the user accept an approved file that was edited later", async () => {
  await intakeAndPlan();
  await runWith(async () => "approve", "approve");
  process.exitCode = undefined;
  await run("approve");
  expect(last()).toContain("not waiting for an approval");

  writeFileSync(join(root, DRAFT, "plan.json"), "{}");
  process.exitCode = undefined;
  await runWith(async () => "no", "approve");
  expect(lines.join("\n")).toContain("have changed since");
  expect(last()).toBe("Not approved.");
  await run("verify");
  expect(process.exitCode).toBe(1);

  process.exitCode = undefined;
  await runWith(async () => "approve", "approve");
  expect(last()).toContain("changed plan is approved");
  process.exitCode = undefined;
  await run("verify");
  expect(process.exitCode).toBeUndefined();
});

test("schema command prints JSON Schema for the agent", async () => {
  await run("schema", "product-spec");
  expect(JSON.parse(last()).properties).toHaveProperty("requirements");
  await run("schema", "plan");
  expect(JSON.parse(last()).properties).toHaveProperty("epics");
});
