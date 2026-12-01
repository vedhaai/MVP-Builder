import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect } from "vitest";
import { renderTemplate } from "@mvpb/templates";
import { loadState } from "@mvpb/core";
import type { CommandRunner } from "@mvpb/verify";
import { FakeProvider, MemoryTokenStore, runGit, type GitResult, type Provider } from "@mvpb/providers-core";
import { pollForToken, requestDeviceCode } from "@mvpb/provider-github";
import { buildProgram } from "../src/program.js";
import { FakeArm } from "./fakeArm.js";
import type { Services } from "../src/services.js";
import { DRAFT, put, validPlan, validSpec } from "./fixtures.js";

export const TOKEN = "gho_" + "w".repeat(36);

const GOOD_SPEC = `# Tasks
### Requirement R1: Members can create tasks
#### Scenario: Create a task
- **WHEN** a member submits a title
- **THEN** the task appears on the board
### Requirement R2: Admins invite members
#### Scenario: Invite a member
- **WHEN** an admin enters an email
- **THEN** an invite is sent
`;
const LONG = "The web app talks to the API over HTTPS; the API owns the database and the sessions. ".repeat(4);

export const GOOD_STORIES = {
  stories: [
    { key: "w0-scaffold", title: "Scaffold and CI", acceptance: ["App builds", "CI is green"], dependsOn: [], repos: ["main"], points: 3, wave: 0, requirements: [] },
    { key: "w1-tasks", title: "Create tasks", acceptance: ["A member can add a task", "The task shows on the board"], dependsOn: ["w0-scaffold"], repos: ["main"], points: 5, wave: 1, requirements: ["R1"] },
    { key: "w1-invites", title: "Invite members", acceptance: ["An admin can invite by email"], dependsOn: ["w0-scaffold"], repos: ["main"], points: 3, wave: 1, requirements: ["R2"] },
  ],
};

export const SEPARATE_STORIES = {
  stories: [
    { key: "w0-scaffold", title: "Scaffold and CI", acceptance: ["Both apps build", "CI is green"], dependsOn: [], repos: ["web", "api"], points: 3, wave: 0, requirements: [] },
    { key: "w1-tasks", title: "Create tasks", acceptance: ["A member can add a task"], dependsOn: ["w0-scaffold"], repos: ["web", "api"], points: 5, wave: 1, requirements: ["R1"] },
    { key: "w1-invites", title: "Invite members", acceptance: ["An admin can invite by email"], dependsOn: ["w0-scaffold"], repos: ["api"], points: 3, wave: 1, requirements: ["R2"] },
  ],
};

export type Layout = "monorepo" | "separate";

export interface World {
  root: string;
  lines: string[];
  store: MemoryTokenStore;
  provider: FakeProvider;
  /** What the user types when asked to confirm; undefined means no terminal. */
  answer: { value: string | undefined };
  gitLog: string[][];
  /** The fake Azure used by the preview commands. */
  arm: FakeArm;
  /** Controls the fake check runner and git rebase. */
  ci: { failUnit: boolean; ran: string[]; rebaseConflict: boolean; e2eTitles: string[] | undefined; auditFails: boolean };
  /** Write files into a repo folder and commit them on the current branch. */
  commit(dir: string, files: Record<string, string>, message?: string): void;
  run(...args: string[]): Promise<unknown>;
  /** The fake services, for tests that build their own program. */
  services(): Services;
  all(): string;
  last(): string;
  base(): string;
  setProvider(p: FakeProvider): void;
  /** Take the build from nothing to the point where stories are about to be written. */
  reachStories(layout?: Layout): Promise<void>;
  /** ...and on to the board-sync step (stories imported). */
  reachBoardSync(layout?: Layout): Promise<void>;
  /** ...and through board sync, so the build can start. */
  reachBuild(layout?: Layout): Promise<void>;
  cleanup(): void;
}

export function createWorld(): World {
  const root = mkdtempSync(join(tmpdir(), "mvpb-world-"));
  const w = {
    root,
    lines: [] as string[],
    store: new MemoryTokenStore(),
    provider: new FakeProvider(),
    answer: { value: "approve" as string | undefined },
    gitLog: [] as string[][],
    arm: new FakeArm(),
    ci: { failUnit: false, ran: [] as string[], rebaseConflict: false, e2eTitles: undefined as string[] | undefined, auditFails: false },
  };
  const pushedBranch = new Map<string, string>();

  /** Pretends to run the template's commands; each one writes the report the real tool would. */
  const runCommand: CommandRunner = async (command, { cwd }) => {
    w.ci.ran.push(command);
    const write = (rel: string, text: string) => {
      mkdirSync(dirname(join(cwd, rel)), { recursive: true });
      writeFileSync(join(cwd, rel), text);
    };
    const unit = (failed: number) => JSON.stringify({ numTotalTests: 12, numPassedTests: 12 - failed, numFailedTests: failed, numPendingTests: 0, numTodoTests: 0 });
    if (command === "pnpm test:json") {
      // monorepo layout writes per app; a separate repo writes one report at its root
      if (existsSync(join(cwd, "apps"))) {
        write("apps/api/.mvpb-results/unit.json", unit(w.ci.failUnit ? 2 : 0));
        write("apps/web/.mvpb-results/unit.json", unit(0));
      }
      if (!existsSync(join(cwd, "apps"))) write(".mvpb-results/unit.json", unit(w.ci.failUnit ? 2 : 0));
    }
    if (command.startsWith("pnpm audit")) {
      return w.ci.auditFails ? { code: 1, output: "1 high severity vulnerability: left-pad" } : { code: 0, output: "No known vulnerabilities found" };
    }
    if (command.includes("pnpm e2e")) {
      // a Playwright JSON report. A title starting with "!" is a failing test.
      const titles = w.ci.e2eTitles ?? ["smoke"];
      const specs = titles.map((raw) => {
        const failing = raw.startsWith("!");
        return { title: failing ? raw.slice(1) : raw, tests: [{ status: failing ? "unexpected" : "expected" }] };
      });
      const e2e = JSON.stringify({
        stats: { expected: specs.filter((s) => s.tests[0]!.status === "expected").length, unexpected: specs.filter((s) => s.tests[0]!.status === "unexpected").length, skipped: 0, flaky: 0 },
        suites: [{ title: "final.spec.ts", specs }],
      });
      if (existsSync(join(cwd, "apps"))) write("apps/web/.mvpb-results/e2e.json", e2e);
      else write(".mvpb-results/e2e.json", e2e);
    }
    return { code: 0, output: `ok ${command}` };
  };

  const fakeGit: Services["git"] = async (args, opts): Promise<GitResult> => {
    w.gitLog.push(args);
    const refOf = () => {
      const url = execFileSync("git", ["-C", opts.cwd, "remote", "get-url", "origin"], { encoding: "utf8" }).trim();
      const [owner, name] = url.replace("https://fake.test/", "").replace(".git", "").split("/");
      return { owner: owner!, name: name! };
    };
    if (args[0] === "clone") {
      execFileSync("git", ["init", "-q", "-b", "main", args[2]!]);
      execFileSync("git", ["-C", args[2]!, "remote", "add", "origin", args[1]!]);
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "push") {
      const branch = args.at(-1)!;
      pushedBranch.set(opts.cwd, branch);
      if (branch === "main") w.provider.markPushed(refOf());
      else w.provider.pushBranch(refOf(), branch);
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "fetch") return { code: 0, stdout: "", stderr: "" };
    // the server merged the PR; locally that is a fast-forward to the pushed branch
    // a real merge commit, as the server would make when main has moved since the branch was cut
    if (args[0] === "merge") {
      return runGit(["-c", "user.email=t@t", "-c", "user.name=t", "merge", "--no-edit", pushedBranch.get(opts.cwd) ?? "mvpb/design"], opts);
    }
    if (args[0] === "rebase" && args[1] === "--abort") return { code: 0, stdout: "", stderr: "" };
    if (args[0] === "rebase") return w.ci.rebaseConflict ? { code: 1, stdout: "", stderr: "CONFLICT" } : { code: 0, stdout: "", stderr: "" };
    return runGit(args, opts);
  };

  const services = (): Services => ({
    store: w.store,
    clientId: "c",
    providerFor: () => w.provider as Provider,
    requestDeviceCode,
    pollForToken,
    git: fakeGit,
    runCommand,
    arm: w.arm,
    sleep: async () => {},
  });

  const world: World = {
    ...w,
    commit(dir, files, message = "work") {
      for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, dir, rel)), { recursive: true });
        writeFileSync(join(root, dir, rel), text);
      }
      execFileSync("git", ["-C", join(root, dir), "add", "-A"]);
      execFileSync("git", ["-C", join(root, dir), "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", message]);
    },
    run: (...args) =>
      buildProgram({ root, out: (l) => w.lines.push(l), services: services(), ask: async () => w.answer.value }).parseAsync(["node", "mvpb", ...args]),
    services,
    all: () => w.lines.join("\n"),
    last: () => w.lines.at(-1)!,
    base: () => String(loadState(root).setup["openspecDir"]),
    setProvider(p) {
      w.provider = p;
      (world as { provider: FakeProvider }).provider = p;
    },
    async reachStories(layout = "monorepo") {
      await w.store.set("github", TOKEN);
      w.answer.value = "approve";
      await world.run("init");
      put(root, `${DRAFT}/requirement.md`, "Build a team task tracker.");
      put(root, `${DRAFT}/product-spec.json`, validSpec);
      await world.run("done", "intake");
      put(root, `${DRAFT}/plan.json`, validPlan);
      await world.run("done", "plan");
      await world.run("approve");
      if (layout === "separate") {
        for (const [k, v] of [["platform", "github"], ["name", "shop"], ["owner", "alice"], ["repoMode", "create-new"], ["layout", "separate"]] as const) {
          await world.run("setup", "answer", k, v);
        }
      }
      await world.run("setup", "defaults");
      await world.run("setup", "apply");
      // The repos start with only a README. In a real build the first story scaffolds the project (its
      // mvpb.json, CI, migrations, ...). Here that story is taken as already merged: the old Node template
      // stands in for the agent's scaffold, so the checks and the integrity guard have a real baseline.
      const repos = loadState(root).setup["repos"] as Record<string, { dir: string }>;
      const scaffold = renderTemplate({ stack: "react-node-postgres", layout, name: loadState(root).setup["name"] as string, title: "Team Task Tracker", owner: "alice" });
      for (const [role, r] of Object.entries(repos)) {
        if (role === "spec") continue;
        const files = (scaffold as Record<string, { path: string; content: string }[] | undefined>)[role] ?? [];
        world.commit(r.dir, Object.fromEntries(files.filter((f) => !existsSync(join(root, r.dir, f.path))).map((f) => [f.path, f.content])), "chore: scaffold");
      }
      const b = world.base();
      for (const [k, v] of Object.entries({
        "architecture.md": LONG,
        "data-model.md": "Table task (id, title)",
        "page-map.md": "Board page at /board. Empty state: no tasks yet. Loading and error states: skeleton, then a retry message.", "design-system.md": "# Subject and audience\nA team task tracker for small teams.\n## Color\nInk #14171f, paper #f7f5f0, accent #0f766e, alert #b91c1c.\n## Type\nOne serif family for headings, system sans for body.\n## Layout\nLeft-aligned board.\n## Principles\nCalm and dense.\n## Review against generic defaults\nDropped the stock card grid.",
        "openapi.yaml": 'openapi: "3.1.0"\ninfo:\n  title: x\npaths:\n  /tasks:\n    get:\n      summary: list\n',
        "specs/tasks.md": GOOD_SPEC,
      })) put(root, `${b}/${k}`, v);
      await world.run("done", "design");
      put(root, `${b}/reviews/review-plan.json`, {
        checkpoint: "plan", verdict: "pass", summary: "Fine.", findings: [],
        traceability: [{ requirementId: "R1", status: "covered" }, { requirementId: "R2", status: "covered" }],
      });
      await world.run("done", "plan-review");
      await world.run("approve");
      await world.run("publish"); // the spec repo merges at once; a monorepo waits for the check
      if (loadState(root).step === "publish-design") {
        const repoName = ((loadState(root).setup["repos"] as Record<string, { name: string }>)["main"])!.name;
        const pr = (await w.provider.findOpenPullRequest({ owner: "alice", name: repoName }, "mvpb/design"))!;
        await w.provider.postStatus({ owner: "alice", name: repoName }, pr.headSha, "success", "checks");
        await world.run("publish");
      }
      expect(loadState(root).step).toBe("stories");
      w.lines.length = 0;
    },
    async reachBoardSync(layout = "monorepo") {
      await world.reachStories(layout);
      put(root, `${world.base()}/stories.json`, layout === "separate" ? SEPARATE_STORIES : GOOD_STORIES);
      await world.run("done", "stories");
      expect(loadState(root).step).toBe("board-sync");
      w.lines.length = 0;
    },
    async reachBuild(layout = "monorepo") {
      await world.reachBoardSync(layout);
      await world.run("board", "sync");
      expect(loadState(root).step).toBe("build");
      w.lines.length = 0;
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
      process.exitCode = undefined;
    },
  };
  // keep the live provider reachable through world.provider after setProvider
  Object.defineProperty(world, "provider", { get: () => w.provider, configurable: true });
  return world;
}
