import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { scaffoldFor } from "./scaffold.js";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  agentPrompt,
  parseNext,
  runAutopilot,
  type AgentError,
  type AgentResult,
  type AgentRunner,
  type AutopilotOptions,
  type MvpbRunner,
} from "../src/autopilot.js";
import { GOOD_TITLES, REPO, ref, state, work } from "./flows.js";
import { put, validPlan, validSpec } from "./fixtures.js";
import { GOOD_STORIES, createWorld, type World } from "./world.js";

let w: World;
beforeEach(async () => {
  w = createWorld();
  process.exitCode = undefined;
  await w.store.set("github", "gho_" + "a".repeat(36));
});
afterEach(() => w.cleanup());

const LONG = "The web app talks to the API over HTTPS; the API owns the database and the sessions. ".repeat(4);
const GOOD_SPEC_MD = `# Tasks
### Requirement R1: Members can create tasks
#### Scenario: Create a task
- **WHEN** a member submits a title
- **THEN** the task appears on the board
### Requirement R2: Admins invite members
#### Scenario: Invite a member
- **WHEN** an admin enters an email
- **THEN** an invite is sent
`;

/** Runs an mvpb command in process, the way autopilot does. */
const mvpb: MvpbRunner = async (args) => {
  const before = w.lines.length;
  process.exitCode = undefined;
  try {
    await w.run(...args);
  } catch (e) {
    process.exitCode = undefined;
    return { code: 1, text: (e as Error).message };
  }
  const code = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { code, text: w.lines.slice(before).join("\n") };
};

/**
 * Stands in for Claude Code: does the step the CLI names, the way the real agent would. Errors can be
 * scripted: each is returned (instead of doing the work) the next time the agent is called.
 */
class ScriptedAgent implements AgentRunner {
  readonly prompts: string[] = [];
  readonly scripted: AgentError[] = [];
  calls = 0;
  costPerCall = 0.4;
  /** Do nothing but claim success, to test the stuck guard. */
  lazy = false;

  async run(prompt: string): Promise<AgentResult> {
    this.prompts.push(prompt);
    this.calls++;
    const err = this.scripted.shift();
    if (err) return { ok: false, text: "", error: err, costUsd: 0.01 };
    if (!this.lazy) await this.doStep();
    return { ok: true, text: "done", costUsd: this.costPerCall };
  }

  private async doStep() {
    const r = await mvpb(["next", "--json"]);
    const n = parseNext(r.text)!;
    const base = n.outputs?.[0] ? dirname(n.outputs[0]) : "";
    const out = (suffix: string) => n.outputs!.find((p) => p.endsWith(suffix))!;

    if (n.storyId) {
      // a coding story (including the tester's): work, then ask the CLI to measure it
      const extra = n.role === "tester" ? { "apps/web/e2e/final.spec.ts": "// the tester's tests\n" } : {};
      work(w, n.storyId, extra);
      await mvpb(["done", n.storyId]);
      return;
    }
    switch (n.step) {
      case "intake":
        put(w.root, out("requirement.md"), "Build a team task tracker.");
        put(w.root, out("product-spec.json"), validSpec);
        await mvpb(["done", "intake"]);
        break;
      case "plan":
        put(w.root, out("plan.json"), validPlan);
        await mvpb(["done", "plan"]);
        break;
      case "design": {
        // The repos start with a README only; the scaffold story's output (project files, mvpb.json, CI) is taken
        // as already merged, with a small fixture standing in, so the checks have a real baseline.
        const scaffold = scaffoldFor("monorepo").main ?? [];
        w.commit(REPO, Object.fromEntries(scaffold.filter((f) => !existsSync(join(w.root, REPO, f.path))).map((f) => [f.path, f.content])), "chore: scaffold");
        for (const [f, text] of Object.entries({ "architecture.md": LONG, "data-model.md": "Table task (id, title)", "page-map.md": "Board page at /board. Empty state: no tasks yet. Loading and error states: skeleton, then a retry message.", "design-system.md": "# Subject and audience\nA team task tracker for small teams.\n## Color\nInk #14171f, paper #f7f5f0, accent #0f766e, alert #b91c1c.\n## Type\nOne serif family for headings, system sans for body.\n## Layout\nLeft-aligned board.\n## Principles\nCalm and dense.\n## Review against generic defaults\nDropped the stock card grid.", "openapi.yaml": 'openapi: "3.1.0"\ninfo:\n  title: x\npaths:\n  /tasks:\n    get:\n      summary: list\n', "specs/tasks.md": GOOD_SPEC_MD })) {
          put(w.root, `${base}/${f}`, text);
        }
        await mvpb(["done", "design"]);
        break;
      }
      case "plan-review":
        put(w.root, out("review-plan.json"), {
          checkpoint: "plan", verdict: "pass", summary: "Fine.", findings: [],
          traceability: [{ requirementId: "R1", status: "covered" }, { requirementId: "R2", status: "covered" }],
        });
        await mvpb(["done", "plan-review"]);
        break;
      case "stories":
        put(w.root, out("stories.json"), GOOD_STORIES);
        await mvpb(["done", "stories"]);
        break;
      case "wave-review": {
        const excluded = Object.values(state(w).stories).filter((s) => s.wave === n.wave && s.status !== "merged").map((s) => s.id);
        put(w.root, n.outputs![0]!, { checkpoint: "wave", verdict: "pass", summary: "ok", excludedStories: excluded });
        await mvpb(["done", "wave-review", "--wave", String(n.wave)]);
        break;
      }
      case "final-review":
        put(w.root, out("review-final.json"), {
          checkpoint: "final", verdict: "pass", summary: "Matches the brief.", findings: [],
          traceability: [{ requirementId: "R1", status: "covered" }, { requirementId: "R2", status: "covered" }],
        });
        await mvpb(["done", "final-review"]);
        break;
      default:
        throw new Error(`the scripted agent does not know ${n.step}`);
    }
  }
}

/** CI finishes: every open PR the build knows about gets a green required check. */
async function ciTurnsGreen() {
  const s = state(w);
  const branches = ["mvpb/design", "mvpb/handover", ...Object.values(s.stories).map((x) => x.branch).filter((b): b is string => !!b)];
  for (const b of branches) {
    const pr = await w.provider.findOpenPullRequest(ref, b);
    if (pr) await w.provider.postStatus(ref, pr.headSha, "success", "checks");
  }
}
const ciSafely = async () => {
  try {
    await ciTurnsGreen();
  } catch {
    // no repository yet: nothing to run CI on
  }
};

function options(agent: AgentRunner, over: Partial<AutopilotOptions> = {}, sleeps: number[] = [], log: string[] = []): AutopilotOptions {
  return {
    root: w.root,
    mvpb,
    agent,
    requirement: "Build a team task tracker.",
    pollMs: 1000,
    random: () => 0.5,
    sleep: async (ms) => {
      sleeps.push(ms);
      await ciSafely();
    },
    log: (l) => log.push(l),
    ...over,
  };
}

describe("autopilot: a whole build across API failures", () => {
  test("drives the build, stops at what is yours, survives a 429 and an outage, and finishes", async () => {
    await mvpb(["init"]);
    const agent = new ScriptedAgent();
    const sleeps: number[] = [];
    const log: string[] = [];
    w.ci.e2eTitles = GOOD_TITLES;

    // 1. intake and plan, through a rate limit with a retry-after
    agent.scripted.push({ kind: "rate_limit", retryAfterMs: 2_000 });
    let r = await runAutopilot(options(agent, {}, sleeps, log));
    expect(r.status).toBe("needs-user");
    expect(r.status === "needs-user" && r.reason).toContain("mvpb approve");
    expect(state(w).step).toBe("approve");
    expect(sleeps).toContain(2_000); // it waited the time the API asked for, then resumed the same step
    expect(log.join("\n")).toContain("Rate limited: waiting 2s");
    expect(agent.calls).toBe(3); // 429, then intake, then plan

    // autopilot never approves: the user does
    w.answer.value = "approve";
    await w.run("approve");
    expect(state(w).step).toBe("setup");

    // 2. setup is the user's unless they said to accept defaults
    r = await runAutopilot(options(agent));
    expect(r.status === "needs-user" && r.reason).toContain("--accept-setup-defaults");
    sleeps.length = 0;

    // 3. design and the reviewer, through two overload errors (529) with backoff
    agent.scripted.push({ kind: "overloaded", message: "529 overloaded" }, { kind: "overloaded", message: "529 overloaded" });
    r = await runAutopilot(options(agent, { acceptSetupDefaults: true }, sleeps, log));
    expect(r.status).toBe("needs-user");
    expect(r.status === "needs-user" && r.reason).toContain("mvpb approve");
    expect(state(w).step).toBe("design-approve");
    expect(sleeps).toEqual([1500, 3000]); // 1s*2 and 1s*4, jittered at 0.5
    expect(state(w).setup["openspecDir"]).toBe("team-task-tracker/openspec");

    // the user approves the design
    await w.run("approve");
    expect(state(w).step).toBe("publish-design");

    // 4. everything else runs by itself: publish and merge, stories, the board, every story with CI waits,
    //    wave reviews, final tests, final review, handover
    agent.scripted.push({ kind: "rate_limit", retryAfterMs: 5_000 }, { kind: "overloaded", message: "503" });
    r = await runAutopilot(options(agent, {}, sleeps, log));
    expect(r, JSON.stringify(r) + log.slice(-8).join(" / ")).toMatchObject({ status: "complete" });

    const s = state(w);
    expect(s.completed).toBe(true);
    expect(s.finalReviewPassed).toBe(true);
    expect(Object.values(s.stories).every((x) => x.status === "merged")).toBe(true);
    expect(Object.keys(s.stories)).toHaveLength(4); // three stories and the final tests
    await w.run("status", "--json");
    expect(JSON.parse(w.last()).percent).toBe(100);
    expect((await w.provider.listWorkItems(ref)).filter((i) => i.kind === "story").every((i) => i.closed && i.state === "done")).toBe(true);

    // it paid for what the agent used, and recorded a cost
    expect(r.status === "complete" && r.spentUsd).toBeGreaterThan(3);
    // nothing token-shaped anywhere the agent could see: the prompts, the log, the output
    expect(agent.prompts.join("\n")).not.toContain("gho_");
    expect(log.join("\n")).not.toContain("gho_");
    expect(w.all()).not.toContain("gho_");
    // and the work happened in the real repo with PRs
    expect(await w.provider.getPullRequest(ref, 1)).toBeDefined();
    expect(REPO).toBe("team-task-tracker");
  });
});

describe("autopilot: waiting by itself", () => {
  beforeEach(async () => {
    await mvpb(["init"]);
  });

  test("with waitForApproval it waits at the plan approval and carries on once the user has approved", async () => {
    const agent = new ScriptedAgent();
    const log: string[] = [];
    const sleeps: number[] = [];
    let approved = false;
    let clock = 0;
    const r = await runAutopilot(
      options(agent, {
        waitForApproval: true, acceptSetupDefaults: true, approvalPollMs: 5_000, maxApprovalWaitMs: 60_000, now: () => clock,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
          if (!approved && state(w).step === "approve") {
            approved = true;
            w.answer.value = "approve";
            await w.run("approve"); // the user, in their own terminal
          }
        },
      }, sleeps, log),
    );
    expect(approved).toBe(true);
    expect(log.join("\n")).toContain("APPROVAL NEEDED: the plan is ready");
    expect(log.join("\n")).toContain("Approved. Carrying on.");
    expect(sleeps).toContain(5_000);
    // it went past the plan approval by itself, did setup and the design, and is now waiting at the design approval
    expect(log.join(" | ")).toContain("APPROVAL NEEDED: the design is ready");
    expect(state(w).step).toBe("design-approve");
    expect(r.status === "needs-user" && r.reason).toContain("(design-approve)");
  });

  test("without waitForApproval it still stops at the approval, and gives up waiting after the limit", async () => {
    const agent = new ScriptedAgent();
    let r = await runAutopilot(options(agent));
    expect(r.status === "needs-user" && r.reason).toContain("mvpb approve");
    let clock = 0;
    r = await runAutopilot(options(agent, { waitForApproval: true, now: () => clock, maxApprovalWaitMs: 60_000, approvalPollMs: 30_000, sleep: async (ms) => { clock += ms; } }));
    expect(r.status).toBe("needs-user");
    expect(r.status === "needs-user" && r.reason).toContain("Still waiting for your approval");
  });

  test("with retryUnknownLimits a limit with no reset time is waited out and the step is retried", async () => {
    const agent = new ScriptedAgent();
    agent.scripted.push({ kind: "spend_cap", message: "Claude usage limit reached" });
    let clock = 0;
    const sleeps: number[] = [];
    const log: string[] = [];
    const r = await runAutopilot(options(agent, { retryUnknownLimits: true, now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; } }, sleeps, log));
    expect(r.status).toBe("needs-user"); // it got past the limit and reached the plan approval
    expect(log.join("\n")).toContain("Trying again in 30 minutes");
    expect(sleeps.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(30 * 60_000);
  });

  test("retryUnknownLimits gives up after the usage-limit wait", async () => {
    const agent = new ScriptedAgent();
    for (let i = 0; i < 40; i++) agent.scripted.push({ kind: "spend_cap", message: "usage limit" });
    let clock = 0;
    const r = await runAutopilot(options(agent, { retryUnknownLimits: true, maxUsageLimitWaitMs: 2 * 60 * 60_000, now: () => clock, sleep: async (ms) => { clock += ms; } }));
    expect(r.status).toBe("stopped");
    expect(r.status === "stopped" && r.reason).toContain("did not reset within 2 hours");
  });
});

describe("autopilot: how it handles API errors", () => {
  beforeEach(async () => {
    await mvpb(["init"]);
  });

  test("a spend cap (429 without retry-after) stops the run, says why, and loses nothing", async () => {
    const agent = new ScriptedAgent();
    agent.scripted.push({ kind: "spend_cap", message: "You have reached your workspace spend limit." });
    const r = await runAutopilot(options(agent));
    expect(r.status).toBe("stopped");
    expect(r.status === "stopped" && r.reason).toContain("spend limit was reached");
    expect(r.status === "stopped" && r.reason).toContain("Raise the limit");
    expect(agent.calls).toBe(1); // no retry against a cap
    expect(state(w).step).toBe("intake"); // nothing half-done
  });

  test("a usage limit with a known reset time is waited out on the clock, then the same step resumes", async () => {
    const agent = new ScriptedAgent();
    let clock = 1_000_000;
    agent.scripted.push({ kind: "usage_limit", resetAt: clock + 2 * 60 * 60_000, message: "usage limit reached, resets in 2h" });
    const sleeps: number[] = [];
    const log: string[] = [];
    const r = await runAutopilot(
      options(agent, { now: () => clock, usageLimitBufferMs: 60_000, sleep: async (ms) => { sleeps.push(ms); clock += ms; } }, sleeps, log),
    );
    expect(r.status).not.toBe("stopped"); // it went on after the reset
    expect(clock).toBeGreaterThanOrEqual(1_000_000 + 2 * 60 * 60_000 + 60_000); // woke up after reset plus buffer
    expect(Math.max(...sleeps.slice(0, 9))).toBeLessThanOrEqual(15 * 60_000); // slept in short slices
    expect(log.join(" | ")).toContain("Usage limit reached");
    expect(log.join(" | ")).toContain("has reset");
    expect(agent.calls).toBeGreaterThan(1);
  });

  test("a usage limit that resets too far away stops and says when", async () => {
    const agent = new ScriptedAgent();
    const clock = 1_000_000;
    agent.scripted.push({ kind: "usage_limit", resetAt: clock + 3 * 24 * 60 * 60_000, message: "weekly limit" });
    const sleeps: number[] = [];
    const r = await runAutopilot(options(agent, { now: () => clock, maxUsageLimitWaitMs: 12 * 60 * 60_000 }, sleeps));
    expect(r.status === "stopped" && r.reason).toContain("resets at");
    expect(r.status === "stopped" && r.reason).toContain("more than 12 hours");
    expect(sleeps).toEqual([]);
  });

  test("a rate limit that asks for a very long wait stops instead of sleeping for hours", async () => {
    const agent = new ScriptedAgent();
    agent.scripted.push({ kind: "rate_limit", retryAfterMs: 3 * 60 * 60_000 });
    const sleeps: number[] = [];
    const r = await runAutopilot(options(agent, { maxRateLimitWaitMs: 60 * 60_000 }, sleeps));
    expect(r.status === "stopped" && r.reason).toContain("180 minutes");
    expect(sleeps).toEqual([]);
  });

  test("a stubborn outage is retried with growing delays and then given up on", async () => {
    const agent = new ScriptedAgent();
    for (let i = 0; i < 10; i++) agent.scripted.push({ kind: "overloaded", message: "529" });
    const sleeps: number[] = [];
    const r = await runAutopilot(options(agent, { maxOverloadedRetries: 3 }, sleeps));
    expect(r.status === "stopped" && r.reason).toContain("stayed unavailable after 3 retries");
    expect(sleeps).toEqual([1500, 3000, 6000]); // exponential, jittered
    expect(agent.calls).toBe(4);
  });

  test("a rejected API key stops at once", async () => {
    const agent = new ScriptedAgent();
    agent.scripted.push({ kind: "auth", message: "invalid x-api-key" });
    const r = await runAutopilot(options(agent));
    expect(r.status === "stopped" && r.reason).toContain("The API key was rejected");
    expect(agent.calls).toBe(1);
  });

  test("an agent that fails twice on the same step is reported, not retried forever", async () => {
    const agent = new ScriptedAgent();
    agent.scripted.push({ kind: "failed", message: "ran out of turns" }, { kind: "failed", message: "ran out of turns" });
    const r = await runAutopilot(options(agent));
    expect(r.status === "stopped" && r.reason).toContain("could not complete intake: ran out of turns");
    expect(agent.calls).toBe(2);
  });

  test("the budget is a hard stop, with the spend reported", async () => {
    const agent = new ScriptedAgent();
    agent.costPerCall = 0.6;
    const r = await runAutopilot(options(agent, { maxBudgetUsd: 1 }));
    expect(r.status === "stopped" && r.reason).toContain("budget of $1 is used up");
    expect(r.spentUsd).toBeCloseTo(1.2);
    expect(agent.calls).toBe(2);
  });

  test("an agent that claims success without moving the CLI is caught, not looped on", async () => {
    const agent = new ScriptedAgent();
    agent.lazy = true;
    const r = await runAutopilot(options(agent));
    expect(r.status === "stopped" && r.reason).toContain("the CLI has not moved on");
    expect(agent.calls).toBe(5);
  });
});

describe("autopilot: what it will not do", () => {
  test("it asks for the requirement when there is none, rather than inventing a product", async () => {
    await mvpb(["init"]);
    const agent = new ScriptedAgent();
    const r = await runAutopilot(options(agent, { requirement: undefined as unknown as string }));
    expect(r.status === "needs-user" && r.reason).toContain("--requirement");
    expect(agent.calls).toBe(0);
  });

  test("a workspace that does not match the record is a decision for the user", async () => {
    await mvpb(["init"]);
    // a repo with edits nobody asked for: set up through the real flow, then edit by hand
    const agent = new ScriptedAgent();
    await runAutopilot(options(agent));
    w.answer.value = "approve";
    await w.run("approve");
    await runAutopilot(options(agent, { acceptSetupDefaults: true }));
    const { writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    writeFileSync(join(w.root, REPO, "README.md"), "edited by hand\n");
    const r = await runAutopilot(options(agent));
    expect(r.status === "needs-user" && r.reason).toContain("does not match the record");
    expect(r.status === "needs-user" && r.reason).toContain("mvpb resolve keep|include|discard");
  });

  test("a blocked story pauses the run for the user's decision", async () => {
    await w.reachBuild();
    await w.run("next", "--json");
    work(w, "S-001");
    w.ci.failUnit = true;
    for (let i = 0; i < 5; i++) await w.run("done", "S-001");
    w.ci.failUnit = false;
    // wave 0 holds only S-001, so after its review everything else waits on it
    const agent = new ScriptedAgent();
    const r = await runAutopilot(options(agent));
    expect(r.status).toBe("needs-user");
    expect(r.status === "needs-user" && r.reason).toContain("Blocked stories need a decision");
  });

  test("it stops at the user's approval steps even when the agent could do them", async () => {
    await mvpb(["init"]);
    const agent = new ScriptedAgent();
    await runAutopilot(options(agent));
    expect(state(w).step).toBe("approve");
    const callsBefore = agent.calls;
    const r = await runAutopilot(options(agent));
    expect(r.status === "needs-user" && r.reason).toContain("Autopilot never approves for you");
    expect(agent.calls).toBe(callsBefore);
  });
});

describe("prompts and parsing", () => {
  test("parseNext finds the JSON after board messages, and nothing in plain text", () => {
    const text = 'Board synced: 0 created, 9 updated.\n{\n  "kind": "step",\n  "step": "build",\n  "storyId": "S-001"\n}';
    expect(parseNext(text)).toMatchObject({ kind: "step", storyId: "S-001" });
    expect(parseNext('{"kind":"complete"}')).toEqual({ kind: "complete" });
    expect(parseNext("Next: build (S-001)")).toBeUndefined();
    expect(parseNext("{ not json")).toBeUndefined();
  });

  test("the agent is told which step, which role file, which outputs and which done command", () => {
    const p = agentPrompt({ kind: "step", step: "build", role: "coder", storyId: "S-003", wave: 1, outputs: [] }, undefined);
    for (const needle of ['story S-003', "role coder", "wave 1", ".claude/skills/mvpb/roles/coder.md", "`mvpb done S-003`", "Never ask the user anything", "Never push, merge or touch credentials"]) {
      expect(p, needle).toContain(needle);
    }
    const wave = agentPrompt({ kind: "step", step: "wave-review", role: "reviewer", wave: 2, outputs: ["spec/reviews/review-wave-2.json"] }, undefined);
    expect(wave).toContain("`mvpb done wave-review --wave 2`");
    expect(wave).toContain("spec/reviews/review-wave-2.json");
    expect(wave).toContain("mvpb-reviewer subagent");
  });

  test("the requirement reaches the intake prompt: as text, or as a file to copy verbatim", () => {
    const n = { kind: "step", step: "intake", role: "interviewer", outputs: [".mvpb/draft/requirement.md"] };
    expect(agentPrompt(n, "A tracker for teams")).toContain("The requirement is: A tracker for teams");
    expect(agentPrompt(n, "@brief.md")).toContain("in the file brief.md");
    expect(agentPrompt(n, "@brief.md")).toContain("verbatim");
    expect(agentPrompt({ ...n, step: "plan" }, "x")).not.toContain("The requirement is");
  });
});
