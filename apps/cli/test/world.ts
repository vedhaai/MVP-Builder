import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { loadState } from "@mvpb/core";
import { FakeProvider, MemoryTokenStore, runGit, type GitResult, type Provider } from "@mvpb/providers-core";
import { pollForToken, requestDeviceCode } from "@mvpb/provider-github";
import { buildProgram } from "../src/program.js";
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

export interface World {
  root: string;
  lines: string[];
  store: MemoryTokenStore;
  provider: FakeProvider;
  /** What the user types when asked to confirm; undefined means no terminal. */
  answer: { value: string | undefined };
  gitLog: string[][];
  run(...args: string[]): Promise<unknown>;
  all(): string;
  last(): string;
  base(): string;
  setProvider(p: FakeProvider): void;
  /** Take the build from nothing to the point where stories are about to be written. */
  reachStories(): Promise<void>;
  /** ...and on to the board-sync step (stories imported). */
  reachBoardSync(): Promise<void>;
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
      if (branch === "main") w.provider.markPushed(refOf());
      else w.provider.pushBranch(refOf(), branch);
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "fetch") return { code: 0, stdout: "", stderr: "" };
    if (args[0] === "merge") return runGit(["merge", "--ff-only", "mvpb/design"], opts);
    return runGit(args, opts);
  };

  const services = (): Services => ({
    store: w.store,
    clientId: "c",
    providerFor: () => w.provider as Provider,
    requestDeviceCode,
    pollForToken,
    git: fakeGit,
  });

  const world: World = {
    ...w,
    run: (...args) =>
      buildProgram({ root, out: (l) => w.lines.push(l), services: services(), ask: async () => w.answer.value }).parseAsync(["node", "mvpb", ...args]),
    all: () => w.lines.join("\n"),
    last: () => w.lines.at(-1)!,
    base: () => String(loadState(root).setup["openspecDir"]),
    setProvider(p) {
      w.provider = p;
      (world as { provider: FakeProvider }).provider = p;
    },
    async reachStories() {
      await w.store.set("github", TOKEN);
      w.answer.value = "approve";
      await world.run("init");
      put(root, `${DRAFT}/requirement.md`, "Build a team task tracker.");
      put(root, `${DRAFT}/product-spec.json`, validSpec);
      await world.run("done", "intake");
      put(root, `${DRAFT}/plan.json`, validPlan);
      await world.run("done", "plan");
      await world.run("approve");
      await world.run("setup", "defaults");
      await world.run("setup", "apply");
      const b = world.base();
      for (const [k, v] of Object.entries({
        "architecture.md": LONG,
        "data-model.md": "Table task (id, title)",
        "page-map.md": "Board page at /board",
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
      await world.run("publish"); // waiting for the check
      const pr = (await w.provider.findOpenPullRequest({ owner: "alice", name: "team-task-tracker" }, "mvpb/design"))!;
      await w.provider.postStatus({ owner: "alice", name: "team-task-tracker" }, pr.headSha, "success", "checks");
      await world.run("publish");
      expect(loadState(root).step).toBe("stories");
      w.lines.length = 0;
    },
    async reachBoardSync() {
      await world.reachStories();
      put(root, `${world.base()}/stories.json`, GOOD_STORIES);
      await world.run("done", "stories");
      expect(loadState(root).step).toBe("board-sync");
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
