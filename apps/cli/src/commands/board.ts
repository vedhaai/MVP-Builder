import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ReplanOp, applyReplan, baseDir, parsePlan, parseSpec, requiresScopeApproval } from "@mvpb/core";
import { syncBoard } from "../board.js";
import type { CommandEnv } from "./env.js";

export function registerBoardCommands({ program, ctx, svc, eng, askOnTerminal }: CommandEnv): void {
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
}
