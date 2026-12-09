import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { agentPrompt, doneArgs, runAutopilot, type AgentResult, type AgentRunner, type MvpbRunner } from "../src/autopilot.js";

/** A pretend CLI with one step ("design" or a story) that moves on only when `mvpb done` passes. */
function world(kind: "step" | "story", doneAnswers: ({ code: number; text: string })[]) {
  const calls: string[][] = [];
  let finished = false;
  const answers = [...doneAnswers];
  const mvpb: MvpbRunner = async (args) => {
    calls.push(args);
    if (args[0] === "next") {
      if (finished) return { code: 0, text: JSON.stringify({ kind: "complete" }) };
      const n = kind === "story"
        ? { kind: "step", step: "build", role: "coder", storyId: "S-001", outputs: [] }
        : { kind: "step", step: "design", role: "designer", outputs: ["architecture.md"] };
      return { code: 0, text: JSON.stringify(n) };
    }
    if (args[0] === "done") {
      const a = answers.shift() ?? { code: 0, text: "OK" };
      if (a.code === 0) finished = true;
      return a;
    }
    return { code: 0, text: "" };
  };
  return { mvpb, calls, doneCalls: () => calls.filter((c) => c[0] === "done") };
}

class Agent implements AgentRunner {
  prompts: string[] = [];
  constructor(private readonly then: (n: number) => void = () => {}) {}
  async run(prompt: string): Promise<AgentResult> {
    this.prompts.push(prompt);
    this.then(this.prompts.length);
    return { ok: true, text: "done", costUsd: 0.1 };
  }
}

const opts = (w: ReturnType<typeof world>, agent: AgentRunner) => ({ root: ".", mvpb: w.mvpb, agent, requirement: "x", sleep: async () => {}, log: () => {} });

describe("autopilot finishes a step the agent left undone", () => {
  test("the agent wrote the files but never ran mvpb done: autopilot runs it once instead of redoing the step", async () => {
    const w = world("step", []);
    const agent = new Agent();
    const r = await runAutopilot(opts(w, agent));
    expect(r.status).toBe("complete");
    expect(agent.prompts).toHaveLength(1); // not run again
    expect(w.doneCalls()).toEqual([["done", "design"]]);
  });

  test("when mvpb done reports problems they go into the agent's next prompt, and the work is not started over", async () => {
    const w = world("step", [{ code: 1, text: "design check failed\narchitecture.md is missing a section: Security" }]);
    const agent = new Agent((n) => {
      if (n === 2) void w.mvpb(["done", "design"]); // given the report, the agent fixes it and finishes the step
    });
    const r = await runAutopilot(opts(w, agent));
    expect(r.status).toBe("complete");
    expect(agent.prompts).toHaveLength(2);
    expect(agent.prompts[0]).not.toContain("previous attempt");
    expect(agent.prompts[1]).toContain("previous attempt");
    expect(agent.prompts[1]).toContain("missing a section: Security");
    expect(agent.prompts[1]).toContain("instead of starting over");
  });

  test("a step that never passes still stops after a few tries, and autopilot only tried done once", async () => {
    const w = world("step", Array.from({ length: 10 }, () => ({ code: 1, text: "still wrong" })));
    const agent = new Agent();
    const r = await runAutopilot(opts(w, agent));
    expect(r.status).toBe("stopped");
    expect(w.doneCalls().length).toBeGreaterThanOrEqual(1);
    expect(w.doneCalls().length).toBeLessThanOrEqual(1); // one extra attempt per step, never a loop of them
  });

  test("when the agent did run mvpb done, autopilot does not run it again", async () => {
    const w = world("step", []);
    const agent = new Agent(() => void w.mvpb(["done", "design"])); // the agent finishes the step itself
    const r = await runAutopilot(opts(w, agent));
    expect(r.status).toBe("complete");
    expect(w.doneCalls()).toEqual([["done", "design"]]); // only the agent's own call
  });

  test("stories are left to the agent, because a failed mvpb done counts toward blocking the story", async () => {
    const w = world("story", [{ code: 1, text: "lint failed" }]);
    const agent = new Agent((n) => {
      void w.mvpb(["done", "S-001"]); // the agent runs done itself: it fails the first time, passes the second
      void n;
    });
    const r = await runAutopilot(opts(w, agent));
    expect(r.status).toBe("complete");
    // the only done calls are the agent's own, never one made by autopilot between the runs
    expect(w.doneCalls().length).toBe(2);
  });
});

test("doneArgs matches the step, the story and the wave review", () => {
  expect(doneArgs({ kind: "step", step: "design" })).toEqual(["done", "design"]);
  expect(doneArgs({ kind: "step", step: "build", storyId: "S-004" })).toEqual(["done", "S-004"]);
  expect(doneArgs({ kind: "step", step: "wave-review", wave: 2 })).toEqual(["done", "wave-review", "--wave", "2"]);
  expect(agentPrompt({ kind: "step", step: "design", role: "designer" }, undefined, ".claude/skills/mvpb", true, "boom")).toContain("boom");
});

describe("autopilot after the first failures", () => {
  test("a failed review is not a failure to finish: the build goes back to design and the reviewer is not run again", async () => {
    let state: "review" | "design" | "done" = "review";
    const calls: string[] = [];
    const mvpb: MvpbRunner = async (args) => {
      calls.push(args.join(" "));
      if (args[0] === "next") {
        const n = state === "review" ? { kind: "step", step: "plan-review", role: "reviewer", outputs: [] } : state === "design" ? { kind: "step", step: "design", role: "designer", outputs: [] } : { kind: "complete" };
        return { code: 0, text: JSON.stringify(n) };
      }
      if (args.join(" ") === "done plan-review") {
        state = "design"; // the CLI sends the build back to design after a failed review
        return { code: 1, text: "Not done: Plan review failed (round 1 of 3). Fix the design." };
      }
      if (args.join(" ") === "done design") {
        state = "done";
        return { code: 0, text: "OK" };
      }
      return { code: 0, text: "" };
    };
    const agent = new Agent();
    const log: string[] = [];
    const r = await runAutopilot({ root: ".", mvpb, agent, sleep: async () => {}, log: (l) => log.push(l) });
    expect(r.status).toBe("complete");
    expect(agent.prompts.filter((p) => p.includes("plan-review"))).toHaveLength(1); // the reviewer ran once, not again
    expect(log.join("\n")).toContain("Plan review failed (round 1 of 3)");
  });

  test("a resume does not ask for the requirement again when an earlier run saved it", async () => {
    const root = mkdtempSync(join(tmpdir(), "mvpb-resume-"));
    try {
      mkdirSync(join(root, ".mvpb", "draft"), { recursive: true });
      writeFileSync(join(root, ".mvpb", "draft", "requirement.md"), "A gym website with a hero section.");
      const mvpb: MvpbRunner = async (args) => ({ code: 0, text: args[0] === "next" ? JSON.stringify({ kind: "step", step: "intake", role: "interviewer", outputs: [] }) : "" });
      const agent = new Agent();
      await runAutopilot({ root, mvpb, agent, maxIterations: 1, sleep: async () => {}, log: () => {} });
      expect(agent.prompts).toHaveLength(1);
      expect(agent.prompts[0]).toContain("A gym website with a hero section.");
      // and with nothing saved and nothing passed it still asks
      const empty = mkdtempSync(join(tmpdir(), "mvpb-empty-"));
      const r = await runAutopilot({ root: empty, mvpb, agent: new Agent(), sleep: async () => {}, log: () => {} });
      expect(r.status === "needs-user" && r.reason).toContain("--requirement");
      rmSync(empty, { recursive: true, force: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("when it gives up it says why: what mvpb done reported and what the agent last said", async () => {
    const w = world("step", Array.from({ length: 10 }, () => ({ code: 1, text: "design check failed\narchitecture.md is missing: Security" })));
    const agent: AgentRunner = { run: async () => ({ ok: true, text: "I wrote the files but could not run the checker." }) };
    const r = await runAutopilot(opts(w, agent));
    expect(r.status).toBe("stopped");
    const reason = r.status === "stopped" ? r.reason : "";
    expect(reason).toContain("architecture.md is missing: Security");
    expect(reason).toContain("I wrote the files but could not run the checker.");
  });

  test("with the setup defaults accepted, intake and plan are told not to decide the stack; other steps are not", () => {
    const hint = "decided later by the setup step";
    expect(agentPrompt({ kind: "step", step: "intake", role: "interviewer" }, "x", ".claude/skills/mvpb", true, undefined, true)).toContain(hint);
    expect(agentPrompt({ kind: "step", step: "plan", role: "planner" }, undefined, ".claude/skills/mvpb", true, undefined, true)).toContain(hint);
    expect(agentPrompt({ kind: "step", step: "design", role: "designer" }, undefined, ".claude/skills/mvpb", true, undefined, true)).not.toContain(hint);
    expect(agentPrompt({ kind: "step", step: "intake", role: "interviewer" }, "x")).not.toContain(hint);
  });
});
