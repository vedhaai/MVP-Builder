import { resolve } from "node:path";
import { initWorkspace } from "../init.js";
import { INIT_TARGETS, agentSpec } from "../agents.js";
import { connectOllama, type LocalModel } from "../ollama.js";
import { validateAdopt } from "../adopt.js";
import { describeScan, scanWorkspace } from "../scan.js";
import { pushBranch } from "../push.js";
import type { CommandEnv } from "./env.js";

export function registerAccountCommands({ program, ctx, svc, eng }: CommandEnv): void {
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
      const scan = scanWorkspace(r.root);
      if (r.created && scan.kind !== "empty") ctx.out(`${describeScan(scan)}\n${agentSpec(r.agent).command("start")} will review this with you before building.`);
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
    .command("scan")
    .description("Review what is in the workspace folder: empty, existing code, or other files")
    .option("--json", "machine-readable output")
    .action((o: { json?: boolean }) => {
      const r = scanWorkspace(ctx.root);
      ctx.out(o.json ? JSON.stringify(r, null, 2) : describeScan(r));
    });

  program
    .command("adopt [folders...]")
    .description("Record the folders that hold the existing code to continue (before setup); setup imports them into the repos")
    .option("--clear", "forget the recorded folders")
    .action((folders: string[], o: { clear?: boolean }) => {
      const engine = eng();
      if (typeof engine.state.setup["openspecDir"] === "string") throw new Error("Setup is already applied; the existing code can no longer be added.");
      if (o.clear) {
        engine.updateSetup({ adopt: undefined });
        ctx.out("No existing code will be imported.");
        return;
      }
      if (!folders.length) throw new Error("Name the folders with the existing code, for example: mvpb adopt . (the workspace folder itself) or mvpb adopt web api");
      const adopt = validateAdopt(ctx.root, folders);
      engine.updateSetup({ adopt });
      ctx.out(`Existing code to continue: ${adopt.join(", ")}. Setup copies it into the repos (never .git, dependencies, build output or secret files).`);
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
}
