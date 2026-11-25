import { existsSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { Engine, stateExists } from "@mvpb/core";
import { initWorkspace } from "./init.js";

export const VERSION = "0.0.0";

export interface CliContext {
  root: string;
  out: (line: string) => void;
}

function engineFor(ctx: CliContext): Engine {
  if (!stateExists(ctx.root)) {
    throw new Error("No MVP Builder build here. Run mvpb init in an empty folder first.");
  }
  return new Engine(ctx.root, {
    fileExists: (p) => existsSync(join(ctx.root, p)),
    // measure/itemState/branchHead arrive with the build loop and providers (M4, M9)
  });
}

const print = (ctx: CliContext, json: boolean, value: unknown, text: string) =>
  ctx.out(json ? JSON.stringify(value, null, 2) : text);

export function buildProgram(ctx: CliContext = { root: process.cwd(), out: console.log }): Command {
  const program = new Command("mvpb")
    .description("MVP Builder: turn a requirement into a working MVP")
    .version(VERSION, "-v, --version")
    .exitOverride();

  program
    .command("init [dir]")
    .description("Create the workspace (empty folder) and write the Claude Code commands")
    .action((dir?: string) => {
      const r = initWorkspace(dir ?? ctx.root);
      ctx.out(
        (r.created ? "Workspace created" : "Command files regenerated") +
          ` in ${r.root}\nOpen this folder in Claude Code, trust it, then run /mvpb:start <prompt or @file>.`,
      );
    });

  program
    .command("next")
    .description("Verify, then print the next step")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const engine = engineFor(ctx);
      const v = await engine.verify();
      if (!v.ok) {
        print(ctx, !!o.json, { kind: "verify-failed", issues: v.issues }, `Verify failed:\n- ${v.issues.join("\n- ")}`);
        process.exitCode = 1;
        return;
      }
      const n = engine.next();
      const text =
        n.kind === "step"
          ? `Next: ${n.step}${n.storyId ? ` (${n.storyId})` : ""}${n.wave !== undefined ? ` wave ${n.wave}` : ""}\nRole: ${n.role}\n${n.description}\nOutputs: ${n.outputs.join(", ") || "none"}`
          : n.kind === "paused"
            ? `Paused: ${n.reason}`
            : "Build complete.";
      print(ctx, !!o.json, n, text);
    });

  program
    .command("done <target>")
    .description("Finish a step (or a story ID). The CLI validates and measures.")
    .option("--wave <n>", "wave number for wave-review", (v) => Number(v))
    .option("--manual", "story was fixed by hand; the CLI still measures it")
    .option("--json", "machine-readable output")
    .action(async (target: string, o: { wave?: number; json?: boolean }) => {
      const r = await engineFor(ctx).done(target, o.wave === undefined ? {} : { wave: o.wave });
      print(ctx, !!o.json, r, r.ok ? `OK. Next: ${r.next}` : `Not done: ${r.reason}${r.missing ? `\nMissing: ${r.missing.join(", ")}` : ""}`);
      if (!r.ok) process.exitCode = 1;
    });

  program
    .command("status")
    .description("Progress, current step and story, blocked stories, pause reason")
    .option("--json", "machine-readable output")
    .action((o: { json?: boolean }) => {
      const s = engineFor(ctx).status();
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
    .command("verify")
    .description("Reconcile state against reality")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const v = await engineFor(ctx).verify();
      print(
        ctx,
        !!o.json,
        v,
        v.ok ? "Verified." + (v.repaired.length ? ` Repaired: ${v.repaired.join("; ")}` : "") : `Issues:\n- ${v.issues.join("\n- ")}`,
      );
      if (!v.ok) process.exitCode = 1;
    });

  program
    .command("unblock <story>")
    .description("Retry a blocked story with guidance (attempt counter resets)")
    .requiredOption("--note <guidance>", "guidance for the retry")
    .action((id: string, o: { note: string }) => {
      engineFor(ctx).unblock(id, o.note);
      ctx.out(`${id} unblocked.`);
    });

  program
    .command("descope <story>")
    .description("Remove a story from scope")
    .action((id: string) => {
      engineFor(ctx).descope(id);
      ctx.out(`${id} descoped by user.`);
    });

  return program;
}
