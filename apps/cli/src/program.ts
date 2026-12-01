import { copyFileSync, existsSync, readFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command } from "commander";
import {
  Engine,
  applyReplan,
  baseDir,
  loadState,
  statePath,
  requiresScopeApproval,
  ReplanOp,
  nextSetup,
  validateSetupAnswer,
  type SetupKey,
  type NextSetup,
  jsonSchemaFor,
  parsePlan,
  parseSpec,
  renderPlanSummary,
  stateExists,
} from "@mvpb/core";
import { ProviderError, redact, runGit, type WorkItem } from "@mvpb/providers-core";
import { parseGitHubRemote } from "@mvpb/provider-github";
import { mvpbJsonSchema, parseMvpbConfig, runChecks, summarize } from "@mvpb/verify";
import { requiredCheckContext } from "./scaffold.js";
import { publishDesign, publishHandover } from "./publish.js";
import { HttpArm, msalAuth, type Arm } from "./azure.js";
import { deployPreview, destroyPreview, setupPreview, type PreviewDeps, type PreviewRecord } from "./preview.js";
import { completionMessage, writeHandover } from "./handover.js";
import { syncBoard } from "./board.js";
import { measureStory, prepareStory } from "./story.js";
import { bugStories, finalTestStory, runFinalTesting, writeFinalReport } from "./finaltest.js";
import { applySetup, answersFrom, gatherFacts, SETUP_KEYS } from "./setup.js";
import { initWorkspace } from "./init.js";
import { listFilesUnder } from "./files.js";
import { makeHasher } from "./hash.js";
import { runAutopilot, type AgentRunner, type MvpbRunner } from "./autopilot.js";
import { ClaudeHeadless } from "./claudeRunner.js";
import { AGENT_IDS, agentSpec } from "./agents.js";
import { PlainHeadless, hasHeadless, headlessIds } from "./headless.js";
import { findManualChanges, resolveManualChanges, workspaceIssues, type Resolution } from "./workspace.js";
import { rebuildWorkspace } from "./rebuild.js";
import { pushBranch } from "./push.js";
import { defaultServices, type Services } from "./services.js";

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
    existsSync(join(ctx.root, p)) ? readFileSync(join(ctx.root, p), "utf8") : undefined;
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

const print = (ctx: CliContext, json: boolean, value: unknown, text: string) =>
  ctx.out(json ? JSON.stringify(value, null, 2) : text);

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
    .option("--agent <name>", `the coding agent to write commands for: ${AGENT_IDS.join(", ")}`, "claude")
    .action((dir: string | undefined, o: { agent: string }) => {
      const r = initWorkspace(dir ?? ctx.root, o.agent);
      ctx.out((r.created ? "Workspace created" : "Command files regenerated") + ` in ${r.root} for ${agentSpec(r.agent).label}\n${r.openHint}`);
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

  const setup = program.command("setup").description("Setup questions: platform, account, repos, layout, frontend, backend, database, ORM, UI library, styling, state, auth");

  async function setupContext() {
    const engine = eng();
    const state = engine.state;
    if (state.step !== "setup") {
      throw new Error(`Setup runs after the plan is approved. Current step: ${state.step}.`);
    }
    if (typeof state.setup["openspecDir"] === "string") {
      throw new Error("Setup is already applied. Run /mvpb:continue.");
    }
    const s = svc();
    const { facts, provider } = await gatherFacts(ctx.root, baseDir(state), s.store, s.providerFor);
    return { engine, facts, provider, s, answers: answersFrom(state.setup) };
  }

  const describe = (n: NextSetup): string => {
    if (n.kind === "ready") return "All questions answered. Run: mvpb setup apply";
    if (n.kind === "blocked") return `${n.reason} ${n.action}`;
    const q = n.question;
    const opts = (q.options ?? [])
      .map((o) => `  - ${o.value}: ${o.label}${o.disabledReason ? ` [not available: ${o.disabledReason}]` : ""}${o.value === q.default ? " (default)" : ""}`)
      .join("\n");
    return `${q.key}: ${q.prompt}\n${opts || `  default: ${q.default}`}`;
  };

  setup
    .command("next")
    .description("Show the next question with its options and default")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const { facts, answers } = await setupContext();
      const n = nextSetup(answers, facts);
      print(ctx, !!o.json, n, describe(n));
    });

  setup
    .command("answer <key> <value>")
    .description("Record an answer (validated against what is actually possible)")
    .action(async (key: string, value: string) => {
      if (!(SETUP_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown question ${key}`);
      const { engine, facts, answers } = await setupContext();
      const err = validateSetupAnswer(key as SetupKey, value, answers, facts);
      if (err) {
        ctx.out(`Cannot use that answer: ${err}`);
        process.exitCode = 1;
        return;
      }
      engine.updateSetup({ [key]: value });
      ctx.out(`${key} = ${value}`);
    });

  setup
    .command("defaults")
    .description("Accept the default for every remaining question")
    .action(async () => {
      const { engine, facts, answers } = await setupContext();
      for (;;) {
        const n = nextSetup(answers, facts);
        if (n.kind !== "question") {
          ctx.out(describe(n));
          if (n.kind === "blocked") process.exitCode = 1;
          return;
        }
        const q = n.question;
        const err = validateSetupAnswer(q.key, q.default, answers, facts);
        if (err) throw new Error(`Default for ${q.key} is not usable: ${err}`);
        answers[q.key] = q.default;
        engine.updateSetup({ [q.key]: q.default });
        ctx.out(`${q.key} = ${q.default}`);
      }
    });

  setup
    .command("reset")
    .description("Clear the setup answers (before apply)")
    .action(async () => {
      const { engine } = await setupContext();
      engine.updateSetup(Object.fromEntries([...SETUP_KEYS, "stack"].map((k) => [k, undefined])));
      ctx.out("Setup answers cleared.");
    });

  setup
    .command("apply")
    .description("Create or verify the repos, clone them into subfolders, create the board")
    .action(async () => {
      const { engine, facts, provider, s, answers } = await setupContext();
      const n = nextSetup(answers, facts);
      if (n.kind !== "ready" || !provider) {
        ctx.out(describe(n));
        process.exitCode = 1;
        return;
      }
      const r = await applySetup({ root: ctx.root, engine, provider, store: s.store, ...(facts.detected ? { detected: facts.detected } : {}), ...(facts.detectedExtras ? { detectedExtras: facts.detectedExtras } : {}), ...(facts.detectedProd ? { detectedProd: facts.detectedProd } : {}), ...(s.git ? { git: s.git } : {}) });
      const done = await engine.done("setup");
      const unprotected = Object.entries(r.protection)
        .filter(([, pr]) => !pr.protected)
        .map(([role, pr]) => `WARNING: main in ${r.repos[role as keyof typeof r.repos]?.name ?? role} is NOT protected (${pr.reason ?? "unknown reason"}). Agents work through PRs by convention only until this is fixed.`);
      const lines = [
        ...Object.entries(r.repos).map(([role, x]) => `${role}: ${x.url} -> ./${x.dir}`),
        ...unprotected,
        ...r.warnings.map((x) => `WARNING: ${x}. Check this choice; the agent will be told.`),
        ...(r.board ? [`board: ${r.board.url}`] : []),
        `openspec: ./${r.openspecDir}`,
        done.ok ? `Setup complete. Next: ${done.next}. Run /mvpb:continue.` : `Setup not complete: ${done.reason}`,
      ];
      ctx.out(lines.join("\n"));
      if (!done.ok) process.exitCode = 1;
    });

  program
    .command("checks")
    .description("Run the repo's mvpb.json checks (the verdict is measured here, not reported by the agent)")
    .option("--repo <dir>", "repo folder (default: current folder)")
    .option("--post", "post the result as the mvpb/checks status on the current commit")
    .option("--skip-e2e", "skip the end-to-end tests")
    .option("--no-services", "do not start local services such as the database")
    .action(async (o: { repo?: string; post?: boolean; skipE2e?: boolean; services: boolean }) => {
      const s = svc();
      const dir = o.repo ? resolve(ctx.root, o.repo) : ctx.root;
      const file = join(dir, "mvpb.json");
      if (!existsSync(file)) throw new Error(`No mvpb.json in ${dir}. Run this inside a repo folder.`);
      const parsedConfig = parseMvpbConfig(readFileSync(file, "utf8"));
      if (!parsedConfig.config) throw new Error(`mvpb.json is invalid:\n- ${parsedConfig.errors.join("\n- ")}`);

      const git = s.git ?? runGit;
      let post: { repo: { owner: string; name: string }; sha: string; token: string } | undefined;
      if (o.post) {
        const remote = (await git(["remote", "get-url", "origin"], { cwd: dir })).stdout.trim();
        const repo = parseGitHubRemote(remote);
        const sha = (await git(["rev-parse", "HEAD"], { cwd: dir })).stdout.trim();
        const token = await s.store.get("github");
        if (!repo || !sha) throw new Error("--post needs a GitHub repo with a commit.");
        if (!token) throw new Error("Not signed in. Run: mvpb login github");
        post = { repo, sha, token };
        await s.providerFor(token).postStatus(repo, sha, "pending", "mvpb/checks", "Running checks");
      }

      const report = await runChecks(parsedConfig.config, {
        cwd: dir,
        ...(s.runCommand ? { run: s.runCommand } : {}),
        withServices: o.services,
        ...(o.skipE2e ? { skipE2e: true } : {}),
      });
      ctx.out(summarize(report));
      for (const step of report.steps.filter((x) => !x.ok)) ctx.out(`--- ${step.name} output (tail) ---\n${step.outputTail}`);
      if (post) {
        const t = report.tests;
        const desc = report.ok
          ? `Passed: ${t.unit?.passed ?? 0} unit, ${t.e2e?.passed ?? 0} e2e`
          : `Failed at ${report.steps.find((x) => !x.ok)?.name ?? "checks"}`;
        await s.providerFor(post.token).postStatus(post.repo, post.sha, report.ok ? "success" : "failure", "mvpb/checks", desc);
        ctx.out(`Posted mvpb/checks = ${report.ok ? "success" : "failure"} on ${post.sha.slice(0, 7)}.`);
      }
      if (!report.ok) process.exitCode = 1;
    });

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
      const read = (p: string) => (existsSync(join(ctx.root, p)) ? readFileSync(join(ctx.root, p), "utf8") : "");
      const spec = parseSpec(read(`${base}/product-spec.json`)).spec;
      const plan = spec ? parsePlan(read(`${base}/plan.json`), spec).plan : undefined;
      if (!spec || !plan) return;
      await syncBoard({ root: ctx.root, engine, provider: s.providerFor(token), spec, plan });
    } catch (e) {
      ctx.out(`Board update failed, will retry on the next command: ${(e as Error).message}`);
    }
  }

  const boardCmd = program.command("board").description("The epics, features and stories on the board");

  boardCmd
    .command("sync")
    .description("Make the board match the plan (creates what is missing, updates what changed, never deletes)")
    .action(async () => {
      const engine = eng();
      const state = engine.state;
      if (!["board-sync", "build", "wave-review", "final-testing", "final-review"].includes(state.step)) {
        throw new Error(`There are no stories to put on the board yet (step: ${state.step}).`);
      }
      const s = svc();
      const token = await s.store.get("github");
      if (!token) throw new Error("Not signed in. Run: mvpb login github");
      const base = baseDir(state);
      const read = (p: string) => (existsSync(join(ctx.root, p)) ? readFileSync(join(ctx.root, p), "utf8") : "");
      const spec = parseSpec(read(`${base}/product-spec.json`)).spec;
      const plan = spec ? parsePlan(read(`${base}/plan.json`), spec).plan : undefined;
      if (!spec || !plan) throw new Error("The product spec or plan is invalid.");
      const r = await syncBoard({ root: ctx.root, engine, provider: s.providerFor(token), spec, plan });
      ctx.out(
        `Board synced: ${r.created.length} created, ${r.updated.length} updated, ${r.closed.length} closed, ${r.unchanged} unchanged.` +
          (r.orphans.length ? `
Not in the plan any more (left alone, never deleted): ${r.orphans.join(", ")}` : "") +
          (r.duplicates.length ? `
WARNING: these IDs appear more than once on the board: ${r.duplicates.join(", ")}` : ""),
      );
      if (r.duplicates.length) process.exitCode = 1;
      if (engine.state.step === "board-sync") {
        engine.completeCliStep("board-sync");
        ctx.out("Next: build. Run /mvpb:continue.");
      }
    });

  program
    .command("replan <file>")
    .description("Apply a replan diff (keep, modify, split, add, remove) against existing story IDs")
    .action(async (file: string) => {
      const engine = eng();
      const state = engine.state;
      if (Object.keys(state.stories).length === 0) throw new Error("There is no plan to change yet.");
      const path = resolve(ctx.root, file);
      const ops = JSON.parse(readFileSync(path, "utf8")) as unknown;
      if (!Array.isArray(ops)) throw new Error("A replan is a JSON array of operations.");
      const parsed = ops.map((o) => ReplanOp.parse(o));
      let scopeApproved = false;
      if (requiresScopeApproval(parsed)) {
        const adds = parsed.filter((o) => o.op === "add").length;
        const removes = parsed.filter((o) => o.op === "remove").length;
        const answer = await (ctx.ask ?? askOnTerminal)(
          `This replan changes scope (${adds} added, ${removes} removed, requirements changed). Type "approve" to accept: `,
        );
        if (answer === undefined) {
          ctx.out("A scope change needs your approval in an interactive terminal. Run `mvpb replan` yourself.");
          process.exitCode = 1;
          return;
        }
        if (answer.trim().toLowerCase() !== "approve") {
          ctx.out("Replan not approved.");
          process.exitCode = 1;
          return;
        }
        scopeApproved = true;
      }
      engine.replaceStories(applyReplan(state, parsed, { scopeApproved }));
      ctx.out(`Replan applied (${parsed.length} operations). Run: mvpb board sync`);
    });

  function armFor(): Arm {
    const s = svc();
    if (s.arm) return s.arm;
    const clientId = process.env["MVPB_AZURE_CLIENT_ID"];
    if (!clientId) {
      throw new Error(
        "Azure sign-in needs the MVP Builder Entra app registration. Register a multi-tenant public client app (allow public client flows, delegated Azure Service Management access) and set MVPB_AZURE_CLIENT_ID to its Application (client) ID.",
      );
    }
    return new HttpArm({ token: msalAuth(clientId, (m) => ctx.out(m)).token });
  }

  async function previewDeps(): Promise<PreviewDeps> {
    const s = svc();
    const token = await s.store.get("github");
    if (!token) throw new Error("Not signed in. Run: mvpb login github");
    return { engine: eng(), provider: s.providerFor(token), arm: armFor(), out: ctx.out, ask: ctx.ask ?? askOnTerminal, ...(s.sleep ? { sleep: s.sleep } : {}) };
  }

  const preview = program.command("preview").description("Optional Azure preview deploy (no stored secrets, one resource group, removable)");

  preview
    .command("setup")
    .description("Create the resource group, deploy identity and GitHub variables, after showing exactly what and the cost. Run by the user in a terminal.")
    .option("--subscription <id>", "Azure subscription ID (needed when there are several)")
    .option("--location <region>", "Azure region", "westeurope")
    .action(async (o: { subscription?: string; location: string }) => {
      const state = eng().state;
      if (state.step !== "handover") throw new Error(`The preview is set up after the final review passes (step: ${state.step}).`);
      const outcome = await setupPreview(await previewDeps(), { location: o.location, ...(o.subscription ? { subscriptionId: o.subscription } : {}) });
      if (outcome !== "created") process.exitCode = 1;
    });

  preview
    .command("deploy")
    .description("Run the preview workflow on GitHub and wait for it")
    .option("--wait <minutes>", "how long to wait", (v) => Number(v), 30)
    .action(async (o: { wait: number }) => {
      const r = await deployPreview(await previewDeps(), { waitMs: o.wait * 60_000 });
      if (r.outcome !== "succeeded") process.exitCode = 1;
    });

  preview
    .command("destroy")
    .description("Delete everything the preview created: the resource group and the GitHub variables and environment. Run by the user in a terminal.")
    .action(async () => {
      const outcome = await destroyPreview(await previewDeps());
      if (outcome === "declined" || outcome === "no-terminal") process.exitCode = 1;
    });

  preview
    .command("status")
    .description("What the preview is")
    .action(() => {
      const rec = eng().state.setup["preview"] as PreviewRecord | undefined;
      if (!rec) {
        ctx.out("No preview is set up.");
        return;
      }
      const d = rec.lastDeploy;
      ctx.out(
        `Preview: resource group ${rec.resourceGroup} (${rec.location}) in subscription ${rec.subscriptionId}. ` +
          (d ? `Last deploy ${d.status} on ${d.at.slice(0, 10)}${d.url ? `: ${d.url}` : ""}.` : "Not deployed yet."),
      );
    });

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

  const testCmd = program.command("test").description("Final testing: run and measured by the CLI, never reported by an agent");

  testCmd
    .command("start")
    .description("Create the story in which the tester writes the final end-to-end tests")
    .action(async () => {
      const engine = eng();
      const state = engine.state;
      if (state.step !== "final-testing") throw new Error(`Final testing has not started (step: ${state.step}).`);
      if (state.finalTests) {
        ctx.out(`The final tests are already ${state.finalTests.storyId}. Run mvpb next.`);
        return;
      }
      const s = svc();
      const id = engine.createFinalTestStory(finalTestStory({ root: ctx.root, engine, git: s.git ?? runGit }));
      ctx.out(`Created ${id}: the final end-to-end tests. Its tasks are one test per spec scenario, a permission test per role and an accessibility test per page. Run mvpb next.`);
      await tryBoardSync();
    });

  testCmd
    .command("final")
    .description("Run the final tests on a fresh environment with the audits, write test-report.json, send failures back as bug stories")
    .action(async () => {
      const engine = eng();
      const state = engine.state;
      if (state.step !== "final-testing") throw new Error(`Final testing has not started (step: ${state.step}).`);
      const testStory = state.finalTests ? state.stories[state.finalTests.storyId] : undefined;
      if (!testStory || testStory.status !== "merged") {
        throw new Error("The final tests must be written and merged first: run mvpb test start, then mvpb next.");
      }
      const s = svc();
      const deps = { root: ctx.root, engine, git: s.git ?? runGit, ...(s.runCommand ? { run: s.runCommand } : {}) };
      const { report, rows } = await runFinalTesting(deps);
      writeFinalReport(deps, report, rows);
      const t = report.tests;
      ctx.out(`Final testing on a fresh environment: ${t.passed}/${t.total} end-to-end tests passed, ${report.missingScenarios.length} scenarios, ${report.missingRoles.length} roles and ${report.missingPages.length} pages without a passing test.`);
      if (report.ok) {
        ctx.out("All final checks passed (tests, scenario/role/accessibility coverage, dependency audit, secret scan). Run mvpb done final-testing.");
        return;
      }
      process.exitCode = 1;
      ctx.out(`Failures:\n- ${report.failures.join("\n- ")}`);
      const bugs = engine.addBugStories(bugStories(deps, report));
      if (bugs.escalated) {
        ctx.out(engine.state.pauseReason ?? "Final testing failed three times; the user decides.");
        return;
      }
      ctx.out(`Bug stories created: ${bugs.ids.join(", ")}. The build resumes; run mvpb next.`);
      await tryBoardSync();
    });

  const ci = program.command("ci").description("How merges are checked: GitHub Actions, or the CLI-posted mvpb/checks status");

  ci.command("status")
    .description("Show which check branch protection requires")
    .action(() => {
      const mode = eng().state.setup["ciMode"] === "mvpb-checks" ? "mvpb-checks" : "actions";
      ctx.out(`CI mode: ${mode}. Required check: ${requiredCheckContext(mode)}`);
    });

  /** Record the CI mode and move branch protection to the matching required check. */
  async function switchCiMode(mode: "actions" | "mvpb-checks"): Promise<void> {
    const engine = eng();
    const s = svc();
    const token = await s.store.get("github");
    const repos = (engine.state.setup["repos"] ?? {}) as Record<string, { owner: string; name: string; dir: string }>;
    const code = Object.entries(repos).filter(([role]) => role !== "spec");
    if (code.length > 0 && !token) throw new Error("Not signed in, so branch protection cannot be updated. Run: mvpb login github");
    const results: string[] = [];
    for (const [, r] of code) {
      const res = await s.providerFor(token!).updateRequiredChecks({ owner: r.owner, name: r.name }, [requiredCheckContext(mode)]);
      results.push(res.protected ? `${r.name}: main now requires "${requiredCheckContext(mode)}" (${res.method})` : `${r.name}: WARNING could not update protection (${res.reason}). Merges are not gated by a check there.`);
    }
    engine.updateSetup({ ciMode: mode });
    ctx.out([`CI mode: ${mode}.`, ...results].join("\n"));
  }

  ci.command("fallback")
    .description("Use the CLI-posted mvpb/checks status (for example when Actions minutes run out)")
    .action(() => switchCiMode("mvpb-checks"));

  ci.command("actions")
    .description("Go back to the hosted CI (GitHub Actions) as the required check")
    .action(() => switchCiMode("actions"));

  const review = program.command("review").description("Decide what happens after the plan review failed three times");

  review
    .command("retry")
    .description("Give guidance and ask for another design attempt")
    .requiredOption("--note <guidance>", "what the designer should do differently")
    .action((o: { note: string }) => {
      eng().retryReview(o.note);
      ctx.out("Design reopened with your guidance. Run /mvpb:continue.");
    });

  review
    .command("override")
    .description("Accept the design although the reviewer rejected it. Must be run by the user in a terminal.")
    .requiredOption("--note <reason>", "why the design is acceptable as it is")
    .action(async (o: { note: string }) => {
      const engine = eng();
      const answer = await (ctx.ask ?? askOnTerminal)(`Type "override" to accept the design despite the failed reviews (${o.note}): `);
      if (answer === undefined) {
        ctx.out("Overriding a review needs an interactive terminal. Run this yourself in a terminal.");
        process.exitCode = 1;
        return;
      }
      if (answer.trim().toLowerCase() !== "override") {
        ctx.out("Not overridden.");
        process.exitCode = 1;
        return;
      }
      engine.overrideReview(o.note);
      ctx.out("Review overridden and recorded. Next: your design approval (mvpb approve).");
    });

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
        existsSync(join(ctx.root, p)) ? readFileSync(join(ctx.root, p), "utf8") : "";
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
    .description("Print the JSON Schema for product-spec, plan or mvpb (the checks file every repo has)")
    .action((name: string) => {
      if (name === "mvpb") {
        ctx.out(JSON.stringify(mvpbJsonSchema(), null, 2));
        return;
      }
      if (name !== "product-spec" && name !== "plan") {
        throw new Error("schema name: product-spec | plan | mvpb");
      }
      ctx.out(JSON.stringify(jsonSchemaFor(name), null, 2));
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
    .option("--agent <name>", "the coding agent to drive: claude, codex or gemini", "claude")
    .option("--requirement <text|@file>", "the product requirement, for the first step")
    .option("--accept-setup-defaults", "accept every default in the setup questions")
    .option("--max-budget-usd <n>", "stop when the agent has spent this much")
    .option("--max-usage-wait-hours <n>", "when a usage/token limit says when it resets, wait up to this long and resume by itself", "12")
    .option("--max-iterations <n>", "stop after this many steps", "500")
    .option("--max-turns <n>", "turns the agent may use for one step", "60")
    .action(async (o: { agent: string; requirement?: string; acceptSetupDefaults?: boolean; maxBudgetUsd?: string; maxUsageWaitHours: string; maxIterations: string; maxTurns: string }) => {
      if (o.agent !== "claude" && !hasHeadless(o.agent)) {
        const known = (AGENT_IDS as readonly string[]).includes(o.agent);
        throw new Error(
          `Autopilot supports --agent ${["claude", ...headlessIds].join(", ")}. ` +
            (known ? `${agentSpec(o.agent).label} has no headless mode here: use ${agentSpec(o.agent).command("start")} in the app.` : `Unknown agent "${o.agent}".`),
        );
      }
      const spec = agentSpec(o.agent);
      let runner: AgentRunner;
      if (hasHeadless(o.agent)) {
        PlainHeadless.requireApiKey(o.agent);
        runner = new PlainHeadless(o.agent);
      } else {
        ClaudeHeadless.requireApiKey();
        runner = new ClaudeHeadless();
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
