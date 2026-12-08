import { copyFileSync } from "node:fs";
import { statePath, stateExists } from "@mvpb/core";
import { runGit } from "@mvpb/providers-core";
import { findManualChanges, resolveManualChanges, type Resolution } from "../workspace.js";
import { rebuildWorkspace } from "../rebuild.js";
import { print, type CommandEnv } from "./env.js";

export function registerMaintenanceCommands({ program, ctx, svc, eng, tryBoardSync, askOnTerminal }: CommandEnv): void {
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
}
