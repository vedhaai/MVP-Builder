import { runGit } from "@mvpb/providers-core";
import { completionMessage } from "../handover.js";
import { prepareStory } from "../story.js";
import { runAutopilot, type AgentRunner, type MvpbRunner } from "../autopilot.js";
import { ClaudeHeadless } from "../claudeRunner.js";
import { AGENT_IDS, agentSpec } from "../agents.js";
import { PlainHeadless, hasHeadless, headlessIds } from "../headless.js";
import { connectOllama, type LocalModel } from "../ollama.js";
import { buildProgram } from "../program.js"; // autopilot re-enters the CLI in process, once per step
import { print, type CommandEnv } from "./env.js";

export function registerBuildCommands({ program, ctx, svc, eng, tryBoardSync }: CommandEnv): void {
  program
    .command("next")
    .description("Verify, then print the next step")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const engine = eng();
      const v = await engine.verify();
      if (!v.ok) {
        print(
          ctx,
          !!o.json,
          { kind: "verify-failed", issues: v.issues },
          `Verify failed:\n- ${v.issues.join("\n- ")}`,
        );
        process.exitCode = 1;
        return;
      }
      engine.clearPause("GitHub"); // an earlier outage is over: this command got through
      const n = engine.next();
      let extra: { branch?: string; repos?: string[] } = {};
      if (n.kind === "step" && n.step === "build" && n.storyId && !n.awaitingMerge) {
        // start the story: fresh main, baseline SHA recorded, story branch created
        const story = engine.state.stories[n.storyId]!;
        const s = svc();
        const token = await s.store.get("github");
        if (!token) throw new Error("Not signed in. Run: mvpb login github");
        const prepared = await prepareStory(
          { root: ctx.root, engine, provider: s.providerFor(token), store: s.store, git: s.git ?? runGit },
          story,
        );
        engine.updateStories({ [story.id]: { branch: prepared.branch, repoState: prepared.repoState } });
        const repos = (engine.state.setup["repos"] ?? {}) as Record<string, { dir: string }>;
        extra = { branch: prepared.branch, repos: story.repos.map((r) => repos[r]?.dir ?? r) };
        await tryBoardSync();
      }
      const text =
        n.kind === "step"
          ? `Next: ${n.step}${n.storyId ? ` (${n.storyId})` : ""}${n.wave !== undefined ? ` wave ${n.wave}` : ""}\nRole: ${n.role}\n${n.description}\nOutputs: ${n.outputs.join(", ") || "none"}` +
            (extra.branch ? `\nBranch: ${extra.branch} in ${extra.repos!.join(", ")}. Commit after each task; keep PROGRESS.md current; finish with mvpb done ${n.storyId}.` : "")
          : n.kind === "paused"
            ? `Paused: ${n.reason}`
            : completionMessage(engine);
      print(ctx, !!o.json, { ...n, ...extra }, text);
    });

  program
    .command("done <target>")
    .description("Finish a step (or a story ID). The CLI validates and measures.")
    .option("--wave <n>", "wave number for wave-review", (v) => Number(v))
    .option("--manual", "story was fixed by hand; the CLI still measures it")
    .option("--json", "machine-readable output")
    .action(async (target: string, o: { wave?: number; json?: boolean }) => {
      const r = await eng().done(target, o.wave === undefined ? {} : { wave: o.wave });
      print(
        ctx,
        !!o.json,
        r,
        r.ok
          ? `OK. Next: ${r.next}${r.note ? `\n${r.note}` : ""}`
          : `Not done: ${r.reason}${r.missing ? `\nMissing: ${r.missing.join(", ")}` : ""}`,
      );
      if (!r.ok) process.exitCode = 1;
      if (/^S-\d+$/.test(target)) await tryBoardSync();
    });

  program
    .command("status")
    .description("Progress, current step and story, blocked stories, pause reason")
    .option("--json", "machine-readable output")
    .action((o: { json?: boolean }) => {
      const s = eng().status();
      print(
        ctx,
        !!o.json,
        s,
        `Build ${s.buildId}: ${s.percent}% | step ${s.step}` +
          (s.current.length ? ` | in progress ${s.current.join(", ")}` : "") +
          (s.blocked.length ? ` | blocked ${s.blocked.join(", ")}` : "") +
          (s.pauseReason ? `\nPaused: ${s.pauseReason}` : ""),
      );
    });

  program
    .command("run")
    .description(`Autopilot: drive a coding agent (${["claude", ...headlessIds].join(", ")}) headless, API key only, through the whole build; stops at every step that is yours`)
    .option("--agent <name>", "the coding agent to drive: claude, codex, gemini or crewai", "claude")
    .option("--ollama [model]", "use a local Ollama model instead of a paid API (claude and codex); omit the name to pick from the installed models")
    .option("--ollama-host <url>", "Ollama server (default: $OLLAMA_HOST, else it asks, else http://localhost:11434)")
    .option("--ollama-key <key>", "API key for a hosted Ollama that needs one (or set OLLAMA_API_KEY)")
    .option("--requirement <text|@file>", "the product requirement, for the first step")
    .option("--accept-setup-defaults", "accept every default in the setup questions")
    .option("--max-budget-usd <n>", "stop when the agent has spent this much")
    .option("--max-usage-wait-hours <n>", "when a usage/token limit says when it resets, wait up to this long and resume by itself", "12")
    .option("--max-iterations <n>", "stop after this many steps", "500")
    .option("--max-turns <n>", "turns the agent may use for one step", "60")
    .action(async (o: { agent: string; ollama?: string | true; ollamaHost?: string; ollamaKey?: string; requirement?: string; acceptSetupDefaults?: boolean; maxBudgetUsd?: string; maxUsageWaitHours: string; maxIterations: string; maxTurns: string }) => {
      if (o.agent !== "claude" && !hasHeadless(o.agent)) {
        const known = (AGENT_IDS as readonly string[]).includes(o.agent);
        throw new Error(
          `Autopilot supports --agent ${["claude", ...headlessIds].join(", ")}. ` +
            (known ? `${agentSpec(o.agent).label} has no headless mode here: use ${agentSpec(o.agent).command("start")} in the app.` : `Unknown agent "${o.agent}".`),
        );
      }
      const spec = agentSpec(o.agent);
      let local: LocalModel | undefined;
      if (o.ollama !== undefined) {
        if (o.agent === "gemini") throw new Error("--ollama works with --agent claude or codex; Gemini CLI cannot use a local model.");
        if (o.agent === "crewai") throw new Error("--ollama works with --agent claude or codex. For CrewAI set MVPB_CREW_MODEL=ollama/<model> yourself.");
        local = await connectOllama({ flagHost: o.ollamaHost, flagKey: o.ollamaKey, wantedModel: o.ollama === true ? undefined : o.ollama, out: ctx.out });
        ctx.out(`Using model ${local.model} from Ollama at ${local.host}. Small local models often struggle with long agent loops; expect more retries.`);
      }
      let runner: AgentRunner;
      if (hasHeadless(o.agent)) {
        if (!local) PlainHeadless.requireApiKey(o.agent);
        runner = new PlainHeadless(o.agent, process.env, undefined, local);
      } else {
        if (!local) ClaudeHeadless.requireApiKey();
        runner = new ClaudeHeadless(process.env, "claude", local);
      }
      const run: MvpbRunner = async (args) => {
        const lines: string[] = [];
        const saved = process.exitCode;
        process.exitCode = undefined;
        try {
          await buildProgram({ ...ctx, out: (l) => lines.push(l) }).parseAsync(args, { from: "user" });
        } catch (e) {
          lines.push((e as Error).message);
          process.exitCode = 1;
        }
        const code = Number(process.exitCode ?? 0);
        process.exitCode = saved;
        return { code, text: lines.join("\n") };
      };
      const r = await runAutopilot({
        root: ctx.root,
        mvpb: run,
        agent: runner,
        rolesDir: spec.rolesDir,
        subagents: spec.subagents,
        ...(o.requirement ? { requirement: o.requirement } : {}),
        ...(o.acceptSetupDefaults ? { acceptSetupDefaults: true } : {}),
        ...(o.maxBudgetUsd ? { maxBudgetUsd: Number(o.maxBudgetUsd) } : {}),
        maxIterations: Number(o.maxIterations),
        maxTurns: Number(o.maxTurns),
        maxUsageLimitWaitMs: Number(o.maxUsageWaitHours) * 3_600_000,
        log: ctx.out,
      });
      const spent = `Spent about $${r.spentUsd.toFixed(2)} on the agent.`;
      if (r.status === "complete") {
        ctx.out(completionMessage(eng()));
        ctx.out(spent);
      } else {
        ctx.out(`${r.status === "needs-user" ? "Your turn" : "Stopped"}: ${r.reason} ${spent}`);
        process.exitCode = r.status === "stopped" ? 1 : 0;
      }
    });
}
