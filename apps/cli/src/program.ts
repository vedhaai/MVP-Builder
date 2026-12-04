import { copyFileSync, existsSync, readFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command } from "commander";
import {
  Engine,
  baseDir,
  decodeText,
  exampleFor,
  loadState,
  statePath,
  jsonSchemaFor,
  parsePlan,
  parseSpec,
  renderPlanSummary,
  stateExists,
} from "@mvpb/core";
import { ProviderError, redact, runGit, type WorkItem } from "@mvpb/providers-core";
import { mvpbJsonSchema } from "@mvpb/verify";
import { publishDesign, publishHandover } from "./publish.js";
import { completionMessage, writeHandover } from "./handover.js";
import { syncBoard } from "./board.js";
import { measureStory, prepareStory } from "./story.js";
import { initWorkspace } from "./init.js";
import { listFilesUnder } from "./files.js";
import { makeHasher } from "./hash.js";
import { runAutopilot, type AgentRunner, type MvpbRunner } from "./autopilot.js";
import { ClaudeHeadless } from "./claudeRunner.js";
import { AGENT_IDS, INIT_TARGETS, agentSpec } from "./agents.js";
import { PlainHeadless, hasHeadless, headlessIds } from "./headless.js";
import { connectOllama, type LocalModel } from "./ollama.js";
import { findManualChanges, resolveManualChanges, workspaceIssues, type Resolution } from "./workspace.js";
import { rebuildWorkspace } from "./rebuild.js";
import { pushBranch } from "./push.js";
import { defaultServices, type Services } from "./services.js";
import { print, type CommandEnv } from "./commands/env.js";
import { registerSetupCommands } from "./commands/setup.js";
import { registerChecksCommands } from "./commands/checks.js";
import { registerBoardCommands } from "./commands/board.js";
import { registerPreviewCommands } from "./commands/preview.js";
import { registerFinalTestCommands } from "./commands/finaltest.js";
import { registerCiCommands } from "./commands/ci.js";
import { registerReviewCommands } from "./commands/review.js";

/**
 * The version comes from package.json, so it can never drift from what was published. The source folder,
 * the compiled output and the published bundle each sit one folder below the package root.
 */
export const VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

export interface CliContext {
  root: string;
  out: (line: string) => void;
  /**
   * Ask the human to type a confirmation. Returns undefined when there is no interactive
   * terminal (an agent's shell has none), so agents cannot approve on the user's behalf.
   */
  ask?: (prompt: string) => Promise<string | undefined>;
  /** Keychain, network and git. Defaults are real; tests inject fakes. */
  services?: Services;
}

async function askOnTerminal(prompt: string): Promise<string | undefined> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(prompt);
  } finally {
    rl.close();
  }
}

function engineFor(ctx: CliContext, getServices?: () => Services): Engine {
  if (!stateExists(ctx.root)) {
    throw new Error("No MVP Builder build here. Run mvpb init in an empty folder first.");
  }
  const readIfExists = (p: string) =>
    existsSync(join(ctx.root, p)) ? decodeText(readFileSync(join(ctx.root, p))) : undefined;
  let board: WorkItem[] | undefined;
  const engine: Engine = new Engine(ctx.root, {
    fileExists: (p) => existsSync(join(ctx.root, p)),
    readFile: readIfExists,
    listFiles: (dir) => listFilesUnder(join(ctx.root, dir)),
    moveFile: (from, to) => renameSync(join(ctx.root, from), join(ctx.root, to)),
    hashFiles: makeHasher(ctx.root),
    // Does the recorded board item still exist? A lookup that cannot be made (offline, signed out)
    // answers "unknown": verify must not claim an item is missing because the network is down.
    itemState: async (externalId) => {
      try {
        const s = getServices?.();
        const token = s ? await s.store.get("github") : undefined;
        if (!s || !token) return "unknown";
        const st = loadState(ctx.root);
        const repos = st.setup["repos"] as Record<string, { owner: string; name: string }> | undefined;
        const target = repos?.[String(st.setup["layout"]) === "separate" ? "spec" : "main"];
        if (!target) return "unknown";
        board ??= await s.providerFor(token).listWorkItems({ owner: target.owner, name: target.name });
        const found = board.find((i) => String(i.number) === externalId);
        return found ? (found.closed ? "closed" : "open") : undefined;
      } catch {
        return "unknown";
      }
    },
    workspaceIssues: (state) => workspaceIssues(ctx.root, getServices?.().git ?? runGit, state),
    // Finishing a story is measured here, by the CLI and the provider, never by the agent's word.
    measure: async (story) => {
      const s = getServices?.();
      const token = s ? await s.store.get("github") : undefined;
      if (!s || !token) throw new Error("Not signed in. Run: mvpb login github");
      return measureStory(
        { root: ctx.root, engine, provider: s.providerFor(token), store: s.store, git: s.git ?? runGit, ...(s.runCommand ? { run: s.runCommand } : {}) },
        story,
      );
    },
  });
  return engine;
}

export function buildProgram(raw: CliContext = { root: process.cwd(), out: console.log }): Command {
  // everything the agent can see goes through redaction
  const ctx: CliContext = { ...raw, out: (l) => raw.out(redact(l)) };
  let services: Services | undefined = raw.services;
  const svc = () => (services ??= defaultServices());
  const eng = () => engineFor(ctx, svc);
  const program = new Command("mvpb")
    .description("MVP Builder: turn a requirement into a working MVP")
    .version(VERSION, "-v, --version")
    .exitOverride();

  program
    .command("init [dir]")
    .description("Create the workspace (empty folder) and write the commands for your coding agent")
    .option("--agent <name>", `the coding agent to write commands for: ${INIT_TARGETS.join(", ")} (default all: works in any of them)`, "all")
    .option("--ollama [model]", "use a local Ollama model in the agent (claude or codex); omit the name to pick from the installed models")
    .option("--ollama-host <url>", "Ollama server (default: $OLLAMA_HOST, else it asks, else http://localhost:11434)")
    .option("--ollama-key <key>", "API key for a hosted Ollama that needs one (or set OLLAMA_API_KEY)")
    .action(async (dir: string | undefined, o: { agent: string; ollama?: string | true; ollamaHost?: string; ollamaKey?: string }) => {
      let local: LocalModel | undefined;
      if (o.ollama !== undefined) {
        if (!["all", "claude", "codex", "continue"].includes(o.agent)) throw new Error("--ollama works with --agent all, claude, codex or continue.");
        local = await connectOllama({ flagHost: o.ollamaHost, flagKey: o.ollamaKey, wantedModel: o.ollama === true ? undefined : o.ollama, out: ctx.out });
      }
      const r = initWorkspace(dir ?? ctx.root, o.agent, local);
      ctx.out((r.created ? "Workspace created" : "Command files regenerated") + ` in ${r.root} for ${agentSpec(r.agent).label}\n${r.openHint}`);
      if (local) {
        ctx.out(
          o.agent === "all"
            ? `Local model ${local.model} (Ollama at ${local.host}) is set for Claude Code (.claude/settings.local.json) and Continue (.continue/models/mvpb-ollama.yaml). For Codex start it with: codex --oss --local-provider ollama -m ${local.model}`
            : o.agent === "claude"
            ? `Local model ${local.model} (Ollama at ${local.host}) is set in .claude/settings.local.json for this workspace.`
            : o.agent === "continue"
            ? `Local model ${local.model} (Ollama at ${local.host}) is in .continue/models/mvpb-ollama.yaml. Pick "${local.model}" in the Continue model dropdown and use Agent mode.`
            : `Start Codex with the local model: codex --oss --local-provider ollama -m ${local.model}`,
        );
      }
    });

  program
    .command("login <provider>")
    .description("Sign in (token goes to the OS keychain, never to the agent)")
    .action(async (provider: string) => {
      if (provider !== "github") {
        throw new Error(
          provider === "azure"
            ? "Azure DevOps sign-in comes after the GitHub build loop (planned after M9)."
            : "Provider must be github or azure.",
        );
      }
      const s = svc();
      const device = await s.requestDeviceCode(s.clientId, s.fetch);
      ctx.out(`Open ${device.verificationUri} and enter the code: ${device.userCode}`);
      const { token, scopes } = await s.pollForToken({
        clientId: s.clientId,
        device,
        ...(s.fetch ? { fetch: s.fetch } : {}),
        ...(s.sleep ? { sleep: s.sleep } : {}),
      });
      const missing = ["repo", "project", "workflow"].filter((x) => !scopes.includes(x));
      const user = await s.providerFor(token).currentUser();
      await s.store.set("github", token);
      ctx.out(`Signed in to GitHub as ${user.login}. Token saved in the OS keychain.`);
      if (missing.length) ctx.out(`Warning: the token lacks scopes: ${missing.join(", ")}.`);
    });

  program
    .command("logout <provider>")
    .description("Remove the saved token from the keychain")
    .action(async (provider: string) => {
      if (provider !== "github") throw new Error("Provider must be github.");
      await svc().store.delete("github");
      ctx.out("Signed out of GitHub.");
    });

  program
    .command("push")
    .description("Push the current story branch (the only way code reaches the remote)")
    .option("--repo <dir>", "repo folder (default: current folder)")
    .action(async (o: { repo?: string }) => {
      const s = svc();
      const r = await pushBranch({
        repoDir: o.repo ? resolve(ctx.root, o.repo) : ctx.root,
        store: s.store,
        ...(s.git ? { git: s.git } : {}),
      });
      ctx.out(r.output || (r.ok ? "Pushed." : "Push failed."));
      if (!r.ok) process.exitCode = 1;
    });

  program
    .command("provider-check <provider>")
    .description("Live check: what this account can do (creates a throwaway private repo and project)")
    .requiredOption("--owner <login>", "user or organization to test under")
    .option("--yes", "confirm that a throwaway repo and project will be created")
    .action(async (provider: string, o: { owner: string; yes?: boolean }) => {
      if (provider !== "github") throw new Error("Provider must be github.");
      const s = svc();
      const token = await s.store.get("github");
      if (!token) throw new Error("Not signed in. Run: mvpb login github");
      const p = s.providerFor(token);
      const me = await p.currentUser();
      const owners = await p.listOwners();
      ctx.out(`Signed in as ${me.login}. Owners: ${owners.map((x) => `${x.login} (${x.type})`).join(", ")}`);
      const repoPerm = await p.canCreateRepo(o.owner);
      const boardPerm = await p.canCreateBoard(o.owner);
      ctx.out(`Create repo under ${o.owner}: ${repoPerm.ok ? "yes" : `no (${repoPerm.reason})`}`);
      ctx.out(`Create project under ${o.owner}: ${boardPerm.ok ? "yes" : `no (${boardPerm.reason})`}`);
      if (!o.yes) {
        ctx.out("Re-run with --yes to actually create a throwaway private repo and project.");
        return;
      }
      const name = `mvpb-live-check-${Math.random().toString(36).slice(2, 8)}`;
      if (repoPerm.ok) {
        const repo = await p.createRepo(o.owner, name, { private: true });
        ctx.out(`Repo created: ${repo.url} (empty: ${repo.empty})`);
        if (boardPerm.ok) {
          const b = await p.createBoard(o.owner, name, { linkRepo: repo });
          ctx.out(`Project created and linked: ${b.url}`);
        }
        const prot = await p.protectMain(repo, { requiredChecks: ["mvpb/checks"] });
        ctx.out(`Protect main: ${prot.protected ? `yes via ${prot.method}` : `no (${prot.reason})`}`);
        ctx.out(`Delete the throwaway repo and project by hand when done: ${repo.url}/settings`);
      } else if (boardPerm.ok) {
        const b = await p.createBoard(o.owner, name);
        ctx.out(`Project created: ${b.url}`);
      }
    });

  const cmdEnv: CommandEnv = { program, ctx, svc, eng, tryBoardSync, askOnTerminal };
  registerSetupCommands(cmdEnv);

  registerChecksCommands(cmdEnv);

  /**
   * Keep the board in step with the build. A board outage must not stop the build (spec section 14):
   * the work is already safe in git, so say so and let the next command retry.
   */
  /**
   * A provider outage, rate limit or rejected sign-in must not look like a failed story (spec
   * section 14): retries are already used up, so say why, pause, and lose nothing.
   */
  async function guarded(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      if (e instanceof ProviderError && ["rate_limited", "unavailable", "auth"].includes(e.code)) {
        const what = e.code === "auth" ? "rejected the sign-in" : e.code === "rate_limited" ? "is rate limiting requests" : "is unavailable";
        const reason = `GitHub ${what}: ${e.message}. Nothing was lost and no attempt was spent. ${e.code === "auth" ? "Run mvpb login github, then" : "When it is back,"} run /mvpb:continue.`;
        try {
          eng().pauseFor(reason);
        } catch {
          // no build here yet; the message below is enough
        }
        ctx.out(reason);
        process.exitCode = 1;
        return;
      }
      throw e;
    }
  }

  async function tryBoardSync(): Promise<void> {
    try {
      const engine = eng();
      const state = engine.state;
      if (Object.keys(state.stories).length === 0 || state.step === "board-sync") return;
      const s = svc();
      const token = await s.store.get("github");
      if (!token) return;
      const base = baseDir(state);
      const read = (p: string) => (existsSync(join(ctx.root, p)) ? decodeText(readFileSync(join(ctx.root, p))) : "");
      const spec = parseSpec(read(`${base}/product-spec.json`)).spec;
      const plan = spec ? parsePlan(read(`${base}/plan.json`), spec).plan : undefined;
      if (!spec || !plan) return;
      await syncBoard({ root: ctx.root, engine, provider: s.providerFor(token), spec, plan });
    } catch (e) {
      ctx.out(`Board update failed, will retry on the next command: ${(e as Error).message}`);
    }
  }

  registerBoardCommands(cmdEnv);

  registerPreviewCommands(cmdEnv);

  program
    .command("handover")
    .description("Write the handover report and local run guide, merge the final documentation, and finish the build")
    .action(async () => {
      const engine = eng();
      const state = engine.state;
      if (state.step !== "handover") throw new Error(`Handover starts after the final review (step: ${state.step}).`);
      const s = svc();
      const token = await s.store.get("github");
      if (!token) throw new Error("Not signed in. Run: mvpb login github");
      if (!state.setup["handoverWritten"]) {
        writeHandover(ctx.root, engine);
        engine.updateSetup({ handoverWritten: new Date().toISOString() });
        ctx.out("Wrote the handover report and the local run guide.");
      }
      const r = await publishHandover({ root: ctx.root, engine, provider: s.providerFor(token), store: s.store, git: s.git ?? runGit });
      ctx.out(`${r.status.toUpperCase()}: ${r.detail}`);
      if (r.status === "failed") process.exitCode = 1;
      if (r.status === "merged") {
        await tryBoardSync();
        ctx.out(completionMessage(engine));
      }
    });

  registerFinalTestCommands(cmdEnv);

  registerCiCommands(cmdEnv);

  registerReviewCommands(cmdEnv);
  program
    .command("publish")
    .description("Put the approved design in the spec location through a PR, wait for checks, merge")
    .action(async () => {
      const s = svc();
      const token = await s.store.get("github");
      if (!token) throw new Error("Not signed in. Run: mvpb login github");
      const r = await publishDesign({
        root: ctx.root,
        engine: eng(),
        provider: s.providerFor(token),
        store: s.store,
        git: s.git ?? runGit,
      });
      ctx.out(`${r.status.toUpperCase()}: ${r.detail}`);
      if (r.status === "failed") process.exitCode = 1;
    });

  program
    .command("approve")
    .description("Approve the plan or design. Must be run by the user in a terminal.")
    .action(async () => {
      const engine = eng();
      const target = engine.approvalTarget();
      if (!target) {
        ctx.out(`Nothing to approve right now (step: ${engine.state.step}).`);
        return;
      }
      const base = baseDir(engine.state);
      const read = (p: string) =>
        existsSync(join(ctx.root, p)) ? decodeText(readFileSync(join(ctx.root, p))) : "";
      if (target.step === "approve") {
        const spec = parseSpec(read(`${base}/product-spec.json`)).spec;
        const plan = spec ? parsePlan(read(`${base}/plan.json`), spec).plan : undefined;
        if (!spec || !plan) {
          ctx.out("The plan is not valid yet. Finish intake and plan first.");
          process.exitCode = 1;
          return;
        }
        ctx.out(renderPlanSummary(spec, plan));
      } else {
        ctx.out(`Design files to approve:\n${target.files.map((f) => `  ${f}`).join("\n")}`);
        const reviewText = read(`${base}/reviews/review-plan.json`);
        const decisions = engine.state.reviewDecisions.filter((d) => d.action === "override");
        if (reviewText) {
          const rv = JSON.parse(reviewText) as { verdict: string; summary: string; findings?: { severity: string; message: string }[]; unrequestedScope?: string[] };
          ctx.out(`\nReviewer verdict: ${rv.verdict}\n${rv.summary}`);
          for (const f of rv.findings ?? []) ctx.out(`  [${f.severity}] ${f.message}`);
          for (const s of rv.unrequestedScope ?? []) ctx.out(`  [scope nobody asked for] ${s}`);
        }
        for (const d of decisions) ctx.out(`\nNOTE: you overrode a failing plan review (${d.note}).`);
      }
      const what = target.step === "approve" ? "plan" : "design";
      const answer = await (ctx.ask ?? askOnTerminal)(`\nType "approve" to approve the ${what}: `);
      if (answer === undefined) {
        ctx.out("Approval needs an interactive terminal. Run `mvpb approve` yourself in a terminal.");
        process.exitCode = 1;
        return;
      }
      if (answer.trim().toLowerCase() !== "approve") {
        ctx.out("Not approved.");
        process.exitCode = 1;
        return;
      }
      const r = engine.approve();
      ctx.out(
        r.ok
          ? `Approved. Next: ${r.next}. Run /mvpb:continue in your coding agent.`
          : `Not approved: ${r.reason}`,
      );
      if (!r.ok) process.exitCode = 1;
    });

  program
    .command("schema <name>")
    .description("Print the JSON Schema for product-spec, plan or mvpb (the checks file every repo has); --example prints a valid starting file")
    .option("--example", "print a small valid example of product-spec or plan instead of the schema")
    .action((name: string, o: { example?: boolean }) => {
      if (name === "mvpb") {
        ctx.out(JSON.stringify(mvpbJsonSchema(), null, 2));
        return;
      }
      if (name !== "product-spec" && name !== "plan") {
        throw new Error("schema name: product-spec | plan | mvpb");
      }
      ctx.out(JSON.stringify(o.example ? exampleFor(name) : jsonSchemaFor(name), null, 2));
    });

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

  program
    .command("verify")
    .description("Reconcile state against reality (--rebuild recovers a lost .mvpb/ from the board and git)")
    .option("--json", "machine-readable output")
    .option("--rebuild", "rebuild .mvpb/ from the repos, the board, branches and PRs")
    .action(async (o: { json?: boolean; rebuild?: boolean }) => {
      if (o.rebuild) {
        const s = svc();
        const token = await s.store.get("github");
        if (!token) throw new Error("Not signed in. Run: mvpb login github");
        if (stateExists(ctx.root)) {
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          copyFileSync(statePath(ctx.root), `${statePath(ctx.root)}.before-rebuild-${stamp}`);
        }
        const r = await rebuildWorkspace({ root: ctx.root, provider: s.providerFor(token), git: s.git ?? runGit });
        ctx.out(
          `Rebuilt .mvpb/ from the repos, the board and git: ${Object.keys(r.state.stories).length} stories, step ${r.state.step}.\n- ${r.notes.join("\n- ")}`,
        );
        return;
      }
      const engine = eng();
      const v = await engine.verify();
      print(
        ctx,
        !!o.json,
        v,
        v.ok
          ? "Verified." + (v.repaired.length ? ` Repaired: ${v.repaired.join("; ")}` : "")
          : `Issues:\n- ${v.issues.join("\n- ")}`,
      );
      if (!v.ok) process.exitCode = 1;
    });

  program
    .command("resolve <action>")
    .description("Decide what to do with changes made by hand: keep (stash them), include (commit them in the story), discard")
    .action(async (action: string) => {
      if (!["keep", "include", "discard"].includes(action)) throw new Error("Choose keep, include or discard.");
      const engine = eng();
      const git = svc().git ?? runGit;
      if (action === "discard") {
        const changes = await findManualChanges(ctx.root, git, engine.state);
        if (changes.length === 0) {
          ctx.out("There are no manual changes to resolve.");
          return;
        }
        ctx.out(changes.map((c) => `${c.dir}: ${c.files.join(", ")}`).join("\n"));
        const answer = await (ctx.ask ?? askOnTerminal)('Type "discard" to throw these changes away for good: ');
        if (answer === undefined) {
          ctx.out("Discarding needs an interactive terminal. Run `mvpb resolve discard` yourself in a terminal.");
          process.exitCode = 1;
          return;
        }
        if (answer.trim().toLowerCase() !== "discard") {
          ctx.out("Nothing was discarded.");
          process.exitCode = 1;
          return;
        }
      }
      for (const line of await resolveManualChanges(ctx.root, git, engine.state, action as Resolution)) ctx.out(line);
    });

  program
    .command("unblock <story>")
    .description("Retry a blocked story with guidance (attempt counter resets)")
    .requiredOption("--note <guidance>", "guidance for the retry")
    .action(async (id: string, o: { note: string }) => {
      eng().unblock(id, o.note);
      ctx.out(`${id} unblocked.`);
      await tryBoardSync();
    });

  program
    .command("descope <story>")
    .description("Remove a story from scope")
    .action(async (id: string) => {
      eng().descope(id);
      ctx.out(`${id} descoped by user.`);
      await tryBoardSync();
    });

  // every command gets the same outage handling: pause with the reason, spend no attempt
  const parse = program.parseAsync.bind(program);
  program.parseAsync = async (...args: Parameters<typeof parse>) => {
    await guarded(async () => {
      await parse(...args);
    });
    return program;
  };

  return program;
}
