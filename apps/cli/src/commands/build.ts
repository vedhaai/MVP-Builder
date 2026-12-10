import { runGit } from "@mvpb/providers-core";
import { completionMessage } from "../handover.js";
import { prepareStory } from "../story.js";
import { runAutopilot, type AgentRunner, type MvpbRunner } from "../autopilot.js";
import { AGENT_SPECS, findAgentBinary } from "../agentBinary.js";
import { ClaudeHeadless, findClaudeBinary } from "../claudeRunner.js";
import { AGENT_IDS, agentSpec } from "../agents.js";
import { PlainHeadless, hasHeadless, headlessIds, headlessKeyVars } from "../headless.js";
import { preflight } from "../preflight.js";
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
    .description(`Autopilot: drive a coding agent (${["claude", ...headlessIds].join(", ")}) headless, API key by default (or --login for your own sign-in), through the whole build; stops at every step that is yours`)
    .option("--agent <name>", "the coding agent to drive: claude, codex, gemini or crewai", "claude")
    .option("--login", "use the coding agent's own sign-in (your subscription or account login) instead of an API key; claude, codex and gemini. Off by default. Usage counts against your plan's limits")
    .option("--claude-login", "same as --login (kept for older scripts)")
    .option("--ollama [model]", "use a local Ollama model instead of a paid API (claude and codex); omit the name to pick from the installed models")
    .option("--ollama-host <url>", "Ollama server (default: $OLLAMA_HOST, else it asks, else http://localhost:11434)")
    .option("--ollama-key <key>", "API key for a hosted Ollama that needs one (or set OLLAMA_API_KEY)")
    .option("--requirement <text|@file>", "the product requirement, for the first step")
    .option("--accept-setup-defaults", "accept every default in the setup questions")
    .option("--wait-for-approval", "at the plan and design approval, wait for you to run `mvpb approve` in your own terminal and carry on by itself, instead of stopping")
    .option("--max-approval-wait-hours <n>", "with --wait-for-approval, wait up to this long for each approval", "24")
    .option("--skip-preflight", "do not check git and the GitHub sign-in before starting")
    .option("--max-budget-usd <n>", "stop when the agent has spent this much")
    .option("--max-usage-wait-hours <n>", "when a usage/token limit says when it resets, wait up to this long and resume by itself", "12")
    .option("--max-iterations <n>", "stop after this many steps", "500")
    .option("--max-turns <n>", "turns the agent may use for one step", "60")
    .action(async (o: { agent: string; login?: boolean; claudeLogin?: boolean; ollama?: string | true; ollamaHost?: string; ollamaKey?: string; requirement?: string; acceptSetupDefaults?: boolean; waitForApproval?: boolean; skipPreflight?: boolean; maxApprovalWaitHours: string; maxBudgetUsd?: string; maxUsageWaitHours: string; maxIterations: string; maxTurns: string }) => {
      if (o.agent !== "claude" && !hasHeadless(o.agent)) {
        const known = (AGENT_IDS as readonly string[]).includes(o.agent);
        throw new Error(
          `Autopilot supports --agent ${["claude", ...headlessIds].join(", ")}. ` +
            (known ? `${agentSpec(o.agent).label} has no headless mode here: use ${agentSpec(o.agent).command("start")} in the app.` : `Unknown agent "${o.agent}".`),
        );
      }
      const login = o.login === true || o.claudeLogin === true;
      if (login) {
        if (o.agent === "crewai") throw new Error("--login does not work with CrewAI: it calls a model API, so it needs that provider's API key.");
        if (o.ollama !== undefined) throw new Error("--login and --ollama cannot be combined: pick one.");
        const label = agentSpec(o.agent).label;
        const keys = hasHeadless(o.agent) ? headlessKeyVars(o.agent) : ["ANTHROPIC_API_KEY"];
        const set = keys.filter((k) => process.env[k]);
        if (set.length) ctx.out(`--login: ${set.join(", ")} is set but will be ignored; ${label} will use your own sign-in.`);
        ctx.out(`Using your ${label} sign-in. Make sure you are signed in (run \`${o.agent}\` once and log in). Usage counts against your plan's limits; --max-budget-usd is an estimate here, not a bill.`);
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
        const spec2 = AGENT_SPECS[o.agent];
        const bin = spec2 ? findAgentBinary(spec2) : o.agent;
        if (spec2 && bin !== spec2.name) ctx.out(`${spec.label} is not on PATH here, so autopilot uses the copy from your editor: ${bin}. It reads the same sign-in as your chat.`);
        if (!local && !login) PlainHeadless.requireApiKey(o.agent);
        runner = new PlainHeadless(o.agent, process.env, undefined, local, login);
      } else {
        if (!local && !login) ClaudeHeadless.requireApiKey();
        const bin = findClaudeBinary();
        if (bin !== "claude") ctx.out(`Claude Code is not on PATH here, so autopilot uses the copy from your editor: ${bin}. It reads the same sign-in as your chat.`);
        runner = new ClaudeHeadless(process.env, "claude", local, login);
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
      if (!o.skipPreflight) {
        const sv = svc();
        const problems = await preflight({
          store: sv.store,
          providerFor: sv.providerFor,
          agent: o.agent,
          login,
          out: ctx.out,
          // the same sign-in as `mvpb login github`, run here so it is asked once, at the start
          signIn: async () => {
            // straight to the output (not collected): the device code must be visible while it waits for you
            try {
              await buildProgram(ctx).parseAsync(["login", "github"], { from: "user" });
              return true;
            } catch (e) {
              ctx.out((e as Error).message);
              return false;
            }
          },
        });
        if (problems.length) {
          ctx.out(`Not started: ${problems.join(" ")}`);
          process.exitCode = 1;
          return;
        }
      }
      const r = await runAutopilot({
        root: ctx.root,
        mvpb: run,
        agent: runner,
        rolesDir: spec.rolesDir,
        subagents: spec.subagents,
        ...(o.requirement ? { requirement: o.requirement } : {}),
        ...(o.acceptSetupDefaults ? { acceptSetupDefaults: true } : {}),
        ...(o.waitForApproval ? { waitForApproval: true, maxApprovalWaitMs: Number(o.maxApprovalWaitHours) * 3_600_000 } : {}),
        // a subscription limit that names no reset time is a window to wait out; with an API key it is a spend cap
        ...(login ? { retryUnknownLimits: true } : {}),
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
