import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parseMvpbConfig, playwrightTests, runChecks, scanSecrets, type CommandRunner } from "../src/index.js";

describe("playwrightTests", () => {
  const report = JSON.stringify({
    suites: [
      {
        title: "auth.spec.ts",
        specs: [{ title: "Create a task", tests: [{ status: "expected" }] }],
        suites: [
          {
            title: "admin permissions",
            specs: [
              { title: "can invite", tests: [{ status: "expected" }] },
              { title: "cannot delete", tests: [{ status: "unexpected" }] },
              { title: "later", tests: [{ status: "skipped" }] },
              { title: "retried", tests: [{ status: "flaky" }] },
            ],
          },
        ],
      },
    ],
  });

  test("full titles, with describe blocks and without the file name", () => {
    expect(playwrightTests(report)).toEqual([
      { title: "Create a task", status: "passed" },
      { title: "admin permissions > can invite", status: "passed" },
      { title: "admin permissions > cannot delete", status: "failed" },
      { title: "admin permissions > later", status: "skipped" },
      { title: "admin permissions > retried", status: "passed" },
    ]);
  });

  test("an empty or suite-less report has no tests", () => {
    expect(playwrightTests("{}")).toEqual([]);
    expect(playwrightTests(JSON.stringify({ suites: [] }))).toEqual([]);
  });
});

describe("scanSecrets", () => {
  const scan = (path: string, text: string) => scanSecrets([{ path, text }]);

  test.each([
    ["a private key", "-----BEGIN RSA PRIVATE KEY-----", "private key"],
    ["an AWS key", 'const k = "AKIAABCDEFGHIJKLMNOP";', "AWS access key"],
    ["a GitHub token", "token=ghp_" + "a".repeat(36), "GitHub token"],
    ["a Slack token", "xoxb-1234567890-abcdefghij", "Slack token"],
    ["a Stripe live key", "sk_live_" + "a".repeat(24), "Stripe secret key"],
    ["a connection string with a real password", "postgres://app:Sup3rS3cretPw@db.prod.example.com:5432/app", "connection string with a real password"],
  ])("finds %s", (_n, text, kind) => {
    const f = scan("src/a.ts", text);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind, path: "src/a.ts", line: 1 });
    expect(f[0]!.excerpt.length).toBeLessThanOrEqual(13); // never the whole secret
  });

  test("a committed .env file is flagged without reading it, but .env.example is fine", () => {
    expect(scan(".env", "A=1")[0]).toMatchObject({ kind: "environment file committed to git" });
    expect(scan("apps/api/.env.local", "A=1")).toHaveLength(1);
    expect(scan(".env.example", "A=1")).toEqual([]);
  });

  test("known development defaults and ordinary code are not findings", () => {
    expect(scan("mvpb.json", '"DATABASE_URL": "postgres://postgres:postgres@localhost:5432/app_test"')).toEqual([]);
    expect(scan("docker-compose.yml", "POSTGRES_PASSWORD: postgres")).toEqual([]);
    expect(scan("README.md", "Set DATABASE_URL=postgres://user:changeme@localhost/app")).toEqual([]);
    expect(scan("src/a.ts", "export const sk = 1; // task_live_value")).toEqual([]);
  });

  test("reports line numbers across a file", () => {
    expect(scan("a.ts", ["x", "y", "AKIAABCDEFGHIJKLMNOP"].join("\n"))[0]!.line).toBe(3);
  });
});

describe("runChecks: fresh environment and selected steps", () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "mvpb-gates-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const cfg = parseMvpbConfig(
    JSON.stringify({
      version: 1,
      services: "up",
      fresh: "down -v && up",
      install: "install",
      lint: "lint",
      typecheck: "typecheck",
      unit: { command: "unit", reports: [{ format: "vitest-json", path: "u.json" }] },
      e2e: { command: "e2e", reports: [{ format: "playwright-json", path: "e.json" }] },
    }),
  ).config!;

  function runner() {
    const calls: string[] = [];
    const run: CommandRunner = async (command, { cwd }) => {
      calls.push(command);
      const put = (rel: string, text: string) => {
        mkdirSync(dirname(join(cwd, rel)), { recursive: true });
        writeFileSync(join(cwd, rel), text);
      };
      if (command === "unit") put("u.json", JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0 }));
      if (command === "e2e") put("e.json", JSON.stringify({ stats: { expected: 1, unexpected: 0, skipped: 0, flaky: 0 } }));
      return { code: 0, output: "" };
    };
    return { run, calls };
  }

  test("fresh resets the environment first, before services and install", async () => {
    const { run, calls } = runner();
    await runChecks(cfg, { cwd: dir, run, fresh: true, withServices: true });
    expect(calls.slice(0, 3)).toEqual(["down -v && up", "up", "install"]);
  });

  test("only runs install plus the chosen steps", async () => {
    const { run, calls } = runner();
    const r = await runChecks(cfg, { cwd: dir, run, only: ["install", "e2e"] });
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["install", "e2e"]);
    expect(r.tests.e2e?.passed).toBe(1);
    expect(r.tests.unit).toBeUndefined();
  });

  test("migrate runs after install and before lint, and a failing migration stops everything", async () => {
    const { run, calls } = runner();
    const withMigrate = { ...cfg, migrate: "migrate" };
    await runChecks(withMigrate, { cwd: dir, run });
    expect(calls.slice(0, 3)).toEqual(["install", "migrate", "lint"]);
    const failing: CommandRunner = async (command) => ({ code: command === "migrate" ? 1 : 0, output: "" });
    const r = await runChecks(withMigrate, { cwd: dir, run: failing });
    expect(r.ok).toBe(false);
    expect(r.steps.map((s) => s.name)).toEqual(["install", "migrate"]);
  });

  test("without a fresh command in mvpb.json, fresh is a no-op rather than an error", async () => {
    const { run, calls } = runner();
    const { fresh: _f, ...rest } = cfg;
    void _f;
    await runChecks(rest, { cwd: dir, run, fresh: true, only: ["install"] });
    expect(calls).toEqual(["install"]);
  });
});
