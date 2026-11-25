import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  parseMvpbConfig,
  parsePlaywrightJson,
  parseVitestJson,
  runChecks,
  scrubEnv,
  summarize,
  type CommandRunner,
  type MvpbConfig,
} from "../src/index.js";

const CONFIG = {
  version: 1,
  services: "docker compose up -d --wait",
  env: { DATABASE_URL: "postgres://x/test" },
  install: "pnpm install",
  lint: "pnpm lint",
  typecheck: "pnpm typecheck",
  unit: { command: "pnpm test:json", reports: [{ format: "vitest-json", path: ".mvpb-results/unit.json" }] },
  e2e: { setup: "pnpm exec playwright install chromium", command: "pnpm e2e", reports: [{ format: "playwright-json", path: ".mvpb-results/e2e.json" }] },
};

const parsed = (over: Record<string, unknown> = {}): MvpbConfig => {
  const r = parseMvpbConfig(JSON.stringify({ ...CONFIG, ...over }));
  if (!r.config) throw new Error(r.errors.join("; "));
  return r.config;
};

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "mvpb-verify-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const vitestReport = (o: { total: number; passed: number; failed: number; pending?: number }) =>
  JSON.stringify({ numTotalTests: o.total, numPassedTests: o.passed, numFailedTests: o.failed, numPendingTests: o.pending ?? 0, numTodoTests: 0 });
const pwReport = (o: { expected: number; unexpected: number; skipped?: number; flaky?: number }) =>
  JSON.stringify({ stats: { expected: o.expected, unexpected: o.unexpected, skipped: o.skipped ?? 0, flaky: o.flaky ?? 0 } });

function put(rel: string, text: string) {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}

/** A runner that records commands and lets each command write reports and choose an exit code. */
function fakeRunner(behaviour: Record<string, { code?: number; writes?: [string, string][] }> = {}) {
  const calls: { command: string; env: NodeJS.ProcessEnv }[] = [];
  const run: CommandRunner = async (command, opts) => {
    calls.push({ command, env: opts.env });
    const b = behaviour[command] ?? {};
    for (const [rel, text] of b.writes ?? []) put(rel, text);
    return { code: b.code ?? 0, output: `ran ${command}` };
  };
  return { run, calls };
}

const greenUnit = { "pnpm test:json": { writes: [[".mvpb-results/unit.json", vitestReport({ total: 12, passed: 12, failed: 0 })]] as [string, string][] } };
const greenE2e = { "pnpm e2e": { writes: [[".mvpb-results/e2e.json", pwReport({ expected: 6, unexpected: 0 })]] as [string, string][] } };

describe("mvpb.json", () => {
  test("accepts the full shape; a bare string becomes a command with no reports", () => {
    const c = parsed({ unit: "pnpm test" });
    expect(c.unit).toEqual({ command: "pnpm test", reports: [] });
    expect(parsed().e2e).toMatchObject({ setup: expect.any(String), reports: [{ format: "playwright-json" }] });
  });

  test("reports readable errors", () => {
    expect(parseMvpbConfig("{").errors).toEqual(["mvpb.json is not valid JSON"]);
    expect(parseMvpbConfig(JSON.stringify({ version: 1 })).errors.join()).toContain("install");
    expect(parseMvpbConfig(JSON.stringify({ ...CONFIG, version: 2 })).errors.join()).toContain("version");
  });
});

describe("report parsing", () => {
  test("vitest and playwright counts", () => {
    expect(parseVitestJson(vitestReport({ total: 10, passed: 7, failed: 1, pending: 2 }))).toEqual({ total: 10, passed: 7, failed: 1, skipped: 2 });
    expect(parsePlaywrightJson(pwReport({ expected: 5, unexpected: 1, skipped: 2, flaky: 1 }))).toEqual({ total: 9, passed: 6, failed: 1, skipped: 2 });
  });
});

describe("runChecks", () => {
  test("runs every declared step in order and reports measured counts", async () => {
    const { run, calls } = fakeRunner({ ...greenUnit, ...greenE2e });
    const report = await runChecks(parsed(), { cwd: dir, run });
    expect(report.ok).toBe(true);
    expect(calls.map((c) => c.command)).toEqual([
      "pnpm install", "pnpm lint", "pnpm typecheck", "pnpm test:json",
      "pnpm exec playwright install chromium", "pnpm e2e",
    ]);
    expect(report.tests.unit).toEqual({ total: 12, passed: 12, failed: 0, skipped: 0 });
    expect(report.tests.e2e?.passed).toBe(6);
    expect(summarize(report)).toContain("unit tests: 12/12 passed");
  });

  test("starts local services only when asked", async () => {
    const a = fakeRunner({ ...greenUnit, ...greenE2e });
    await runChecks(parsed(), { cwd: dir, run: a.run });
    expect(a.calls.map((c) => c.command)).not.toContain("docker compose up -d --wait");
    const b = fakeRunner({ ...greenUnit, ...greenE2e });
    await runChecks(parsed(), { cwd: dir, run: b.run, withServices: true });
    expect(b.calls[0]!.command).toBe("docker compose up -d --wait");
  });

  test("stops at the first failing step and skips the rest", async () => {
    const { run, calls } = fakeRunner({ "pnpm lint": { code: 1 } });
    const report = await runChecks(parsed(), { cwd: dir, run });
    expect(report.ok).toBe(false);
    expect(calls.map((c) => c.command)).toEqual(["pnpm install", "pnpm lint"]);
    expect(report.steps.at(-1)).toMatchObject({ name: "lint", ok: false, exitCode: 1 });
  });

  test("tests that exit 0 but report failures still fail", async () => {
    const { run } = fakeRunner({ "pnpm test:json": { writes: [[".mvpb-results/unit.json", vitestReport({ total: 5, passed: 4, failed: 1 })]] } });
    const report = await runChecks(parsed(), { cwd: dir, run });
    expect(report.ok).toBe(false);
    expect(report.steps.at(-1)).toMatchObject({ name: "unit", ok: false, exitCode: 0, detail: "1 failing" });
  });

  test("a passWithNoTests style cheat fails: zero tests is not a pass", async () => {
    const { run } = fakeRunner({ "pnpm test:json": { writes: [[".mvpb-results/unit.json", vitestReport({ total: 0, passed: 0, failed: 0 })]] } });
    const report = await runChecks(parsed(), { cwd: dir, run });
    expect(report.ok).toBe(false);
    expect(report.steps.at(-1)!.detail).toBe("no tests ran");
  });

  test("a missing report fails even when the command succeeds", async () => {
    const { run } = fakeRunner();
    const report = await runChecks(parsed(), { cwd: dir, run });
    expect(report.ok).toBe(false);
    expect(report.steps.at(-1)!.detail).toContain("missing report .mvpb-results/unit.json");
  });

  test("a stale report from an earlier run is not trusted", async () => {
    put(".mvpb-results/unit.json", vitestReport({ total: 99, passed: 99, failed: 0 }));
    const { run } = fakeRunner(); // the command writes nothing this time
    const report = await runChecks(parsed(), { cwd: dir, run });
    expect(existsSync(join(dir, ".mvpb-results/unit.json"))).toBe(false);
    expect(report.ok).toBe(false);
  });

  test("a step with no declared reports cannot be measured, so it fails", async () => {
    const { run } = fakeRunner();
    const report = await runChecks(parsed({ unit: "pnpm test" }), { cwd: dir, run });
    expect(report.ok).toBe(false);
    expect(report.steps.at(-1)!.detail).toContain("cannot be measured");
  });

  test("e2e can be skipped; a failing e2e setup stops before the tests", async () => {
    const skip = fakeRunner(greenUnit);
    expect((await runChecks(parsed(), { cwd: dir, run: skip.run, skipE2e: true })).ok).toBe(true);
    expect(skip.calls.map((c) => c.command)).not.toContain("pnpm e2e");

    const bad = fakeRunner({ ...greenUnit, "pnpm exec playwright install chromium": { code: 1 } });
    const report = await runChecks(parsed(), { cwd: dir, run: bad.run });
    expect(report.ok).toBe(false);
    expect(bad.calls.map((c) => c.command)).not.toContain("pnpm e2e");
  });

  test("commands run with credentials scrubbed and the repo's own env added", async () => {
    const { run, calls } = fakeRunner({ ...greenUnit, ...greenE2e });
    await runChecks(parsed(), {
      cwd: dir,
      run,
      env: { PATH: "/bin", GITHUB_TOKEN: "ghp_x", NPM_TOKEN: "t", MY_SECRET: "s", AWS_SECRET_ACCESS_KEY: "k", GIT_CONFIG_COUNT: "1", HOME: "/h" },
    });
    const env = calls[0]!.env;
    expect(env["PATH"]).toBe("/bin");
    expect(env["HOME"]).toBe("/h");
    expect(env["DATABASE_URL"]).toBe("postgres://x/test");
    for (const k of ["GITHUB_TOKEN", "NPM_TOKEN", "MY_SECRET", "AWS_SECRET_ACCESS_KEY", "GIT_CONFIG_COUNT"]) expect(env[k], k).toBeUndefined();
  });

  test("scrubEnv keeps ordinary variables", () => {
    expect(scrubEnv({ PATH: "p", NODE_ENV: "test", API_KEY: "x" }, { A: "1" })).toEqual({ PATH: "p", NODE_ENV: "test", A: "1" });
  });
});
