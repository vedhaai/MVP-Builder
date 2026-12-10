import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command } from "commander";
import { Engine, baseDir, decodeText, loadState, parsePlan, parseSpec, stateExists } from "@mvpb/core";
import { ProviderError, redact, runGit, type WorkItem } from "@mvpb/providers-core";
import { syncBoard } from "./board.js";
import { measureStory } from "./story.js";
import { listFilesUnder } from "./files.js";
import { makeHasher } from "./hash.js";
import { workspaceIssues } from "./workspace.js";
import { defaultServices, type Services } from "./services.js";
import type { CommandEnv } from "./commands/env.js";
import { registerSetupCommands } from "./commands/setup.js";
import { registerChecksCommands } from "./commands/checks.js";
import { registerBoardCommands } from "./commands/board.js";
import { registerPreviewCommands } from "./commands/preview.js";
import { registerFinalTestCommands } from "./commands/finaltest.js";
import { registerCiCommands } from "./commands/ci.js";
import { registerReviewCommands } from "./commands/review.js";
import { registerAccountCommands } from "./commands/account.js";
import { registerHandoverCommands } from "./commands/handover.js";
import { registerDesignCommands } from "./commands/design.js";
import { registerBuildCommands } from "./commands/build.js";
import { registerMaintenanceCommands } from "./commands/maintenance.js";
import { registerAuditCommands } from "./commands/audit.js";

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
        const list = () => s.providerFor(token).listWorkItems({ owner: target.owner, name: target.name });
        board ??= await list();
        let found = board.find((i) => String(i.number) === externalId);
        // GitHub's issue list lags a little behind issues created a moment ago (seen live: the last story
        // of a fresh board "not found"). Look again a few times before calling an item missing.
        for (let tries = 0; !found && tries < 4; tries++) {
          await (s.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(2500);
          board = await list();
          found = board.find((i) => String(i.number) === externalId);
        }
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

  const cmdEnv: CommandEnv = { program, ctx, svc, eng, tryBoardSync, askOnTerminal };
  registerAccountCommands(cmdEnv);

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

  registerHandoverCommands(cmdEnv);

  registerFinalTestCommands(cmdEnv);

  registerCiCommands(cmdEnv);

  registerReviewCommands(cmdEnv);
  registerDesignCommands(cmdEnv);
  registerBuildCommands(cmdEnv);
  registerMaintenanceCommands(cmdEnv);
  registerAuditCommands(cmdEnv);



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
