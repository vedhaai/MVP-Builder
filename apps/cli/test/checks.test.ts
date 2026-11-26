import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { newState, saveState } from "@mvpb/core";
import { FakeProvider, MemoryTokenStore } from "@mvpb/providers-core";
import { pollForToken, requestDeviceCode } from "@mvpb/provider-github";
import { renderTemplate } from "@mvpb/templates";
import { parseMvpbConfig, type CommandRunner } from "@mvpb/verify";
import { buildProgram } from "../src/program.js";
import type { Services } from "../src/services.js";

const TOKEN = "gho_" + "c".repeat(36);

let root: string;
let repo: string;
let lines: string[];
let store: MemoryTokenStore;
let provider: FakeProvider;
let ran: string[];

const unitJson = (failed = 0) => JSON.stringify({ numTotalTests: 12, numPassedTests: 12 - failed, numFailedTests: failed, numPendingTests: 0, numTodoTests: 0 });
const e2eJson = JSON.stringify({ stats: { expected: 6, unexpected: 0, skipped: 0, flaky: 0 } });

/** Pretends to run the template's commands; each one writes the report the real tool would. */
function runner(opts: { failUnit?: boolean } = {}): CommandRunner {
  return async (command, { cwd }) => {
    ran.push(command);
    const write = (rel: string, text: string) => {
      mkdirSync(dirname(join(cwd, rel)), { recursive: true });
      writeFileSync(join(cwd, rel), text);
    };
    if (command === "pnpm test:json") {
      write("apps/api/.mvpb-results/unit.json", unitJson(opts.failUnit ? 2 : 0));
      write("apps/web/.mvpb-results/unit.json", unitJson());
    }
    if (command === "pnpm e2e") write("apps/web/.mvpb-results/e2e.json", e2eJson);
    return { code: 0, output: `ok ${command}` };
  };
}

const services = (over: Partial<Services> = {}): Services => ({
  store,
  clientId: "c",
  providerFor: () => provider,
  requestDeviceCode,
  pollForToken,
  runCommand: runner(),
  ...over,
});

const run = (s: Services, ...args: string[]) =>
  buildProgram({ root, out: (l) => lines.push(l), services: s }).parseAsync(["node", "mvpb", ...args]);
const all = () => lines.join("\n");

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "mvpb-checks-"));
  repo = join(root, "shop");
  lines = [];
  ran = [];
  store = new MemoryTokenStore();
  provider = new FakeProvider();
  process.exitCode = undefined;
  for (const f of renderTemplate({ stack: "react-node-postgres", layout: "monorepo", name: "shop", title: "Shop", owner: "alice" }).main!) {
    if (f.path === "mvpb.json") {
      mkdirSync(repo, { recursive: true });
      writeFileSync(join(repo, "mvpb.json"), f.content);
    }
  }
  execFileSync("git", ["init", "-q", "-b", "feature", repo]);
  execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-q", "-m", "x"]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "https://github.com/alice/shop.git"]);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  process.exitCode = undefined;
});

const sha = () => execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

describe("mvpb checks", () => {
  test("runs the repo's declared commands in order and prints measured counts", async () => {
    await run(services(), "checks", "--repo", repo);
    expect(ran).toEqual([
      "docker compose up -d --wait", "pnpm install --frozen-lockfile", "pnpm db:migrate", "pnpm lint", "pnpm typecheck",
      "pnpm test:json", "pnpm --filter ./apps/web exec playwright install chromium", "pnpm e2e",
    ]);
    expect(all()).toContain("unit tests: 24/24 passed");
    expect(all()).toContain("e2e tests: 6/6 passed");
    expect(all()).toContain("All checks passed.");
    expect(process.exitCode).toBeUndefined();
  });

  test("--no-services and --skip-e2e do what they say", async () => {
    await run(services(), "checks", "--repo", repo, "--no-services", "--skip-e2e");
    expect(ran).not.toContain("docker compose up -d --wait");
    expect(ran).not.toContain("pnpm e2e");
  });

  test("failing tests fail the run, show the failing step's output, and set the exit code", async () => {
    await run(services({ runCommand: runner({ failUnit: true }) }), "checks", "--repo", repo);
    expect(process.exitCode).toBe(1);
    expect(all()).toContain("FAIL  unit");
    expect(all()).toContain("2 failing");
    expect(all()).toContain("Checks failed.");
  });

  test("--post reports pending, then the measured verdict, as the mvpb/checks status", async () => {
    await provider.createRepo("alice", "shop");
    await store.set("github", TOKEN);
    const posted: string[] = [];
    const real = provider.postStatus.bind(provider);
    provider.postStatus = async (r, s, state, ctx, d) => {
      posted.push(`${state}:${ctx}`);
      return real(r, s, state, ctx, d);
    };

    await run(services(), "checks", "--repo", repo, "--post");
    expect(posted).toEqual(["pending:mvpb/checks", "success:mvpb/checks"]);
    expect(await provider.getStatuses({ owner: "alice", name: "shop" }, sha())).toEqual({ "mvpb/checks": "success" });
    expect(all()).toContain("Posted mvpb/checks = success");
  });

  test("--post posts failure when checks fail, so a merge stays blocked", async () => {
    await provider.createRepo("alice", "shop");
    await store.set("github", TOKEN);
    await run(services({ runCommand: runner({ failUnit: true }) }), "checks", "--repo", repo, "--post");
    expect(await provider.getStatuses({ owner: "alice", name: "shop" }, sha())).toEqual({ "mvpb/checks": "failure" });
  });

  test("--post needs a sign-in; a missing or invalid mvpb.json is a clear error", async () => {
    await expect(run(services(), "checks", "--repo", repo, "--post")).rejects.toThrow(/mvpb login github/);
    await expect(run(services(), "checks", "--repo", root)).rejects.toThrow(/No mvpb.json/);
    writeFileSync(join(repo, "mvpb.json"), JSON.stringify({ version: 1 }));
    await expect(run(services(), "checks", "--repo", repo)).rejects.toThrow(/mvpb.json is invalid/);
  });

  test("the token is never in the environment of the commands that run agent code", async () => {
    await store.set("github", TOKEN);
    const envs: NodeJS.ProcessEnv[] = [];
    const spy: CommandRunner = async (_c, o) => {
      envs.push(o.env);
      return { code: 1, output: "" };
    };
    process.env["GITHUB_TOKEN"] = TOKEN;
    try {
      await run(services({ runCommand: spy }), "checks", "--repo", repo);
    } finally {
      delete process.env["GITHUB_TOKEN"];
    }
    expect(envs.length).toBeGreaterThan(0);
    expect(envs.every((e) => !Object.values(e).some((v) => v?.includes(TOKEN)))).toBe(true);
  });
});

describe("mvpb ci", () => {
  test("shows the required check and can switch to the CLI-posted status", async () => {
    saveState(root, newState("b1", "design"));
    await run(services(), "ci", "status");
    expect(lines.at(-1)).toBe("CI mode: actions. Required check: checks");
    await run(services(), "ci", "fallback");
    expect(all()).toContain("CI mode: mvpb-checks.");
    await run(services(), "ci", "status");
    expect(lines.at(-1)).toBe("CI mode: mvpb-checks. Required check: mvpb/checks");
  });
});

describe("template mvpb.json files", () => {
  test("every rendered mvpb.json is valid for the CLI, in both layouts", () => {
    for (const layout of ["monorepo", "separate"] as const) {
      const repos = renderTemplate({ stack: "react-node-postgres", layout, name: "shop", title: "Shop", owner: "alice" });
      for (const [role, files] of Object.entries(repos)) {
        const f = files.find((x) => x.path === "mvpb.json");
        if (role === "spec") {
          expect(f).toBeUndefined();
          continue;
        }
        const parsed = parseMvpbConfig(f!.content);
        expect(parsed.errors, `${layout}:${role}`).toEqual([]);
        expect(parsed.config!.unit).toMatchObject({ reports: expect.any(Array) });
        expect(parsed.config!.unit.reports.length).toBeGreaterThan(0);
      }
    }
  });
});
