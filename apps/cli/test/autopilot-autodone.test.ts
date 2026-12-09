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
