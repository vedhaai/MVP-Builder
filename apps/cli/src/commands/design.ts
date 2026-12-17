import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { baseDir, decodeText, exampleFor, jsonSchemaFor, parsePlan, parseSpec, renderPlanSummary } from "@mvpb/core";
import { runGit } from "@mvpb/providers-core";
import { mvpbJsonSchema } from "@mvpb/verify";
import { publishDesign } from "../publish.js";
import type { CommandEnv } from "./env.js";

export function registerDesignCommands({ program, ctx, svc, eng, askOnTerminal }: CommandEnv): void {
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
        // A design or plan that was approved and then edited: say so, and let the user accept the new version.
        const stale = engine.staleApprovals();
        if (stale.length === 0) {
          ctx.out(`Nothing to approve right now: the build is at step "${engine.state.step}", not waiting for an approval. Run mvpb status to see what it is doing.`);
          return;
        }
        for (const st of stale) {
          const what = st.step === "approve" ? "plan" : "design";
          ctx.out(`The ${what} was approved, but these files have changed since:\n${st.changed.map((f) => `  ${f}`).join("\n")}`);
          const a = await (ctx.ask ?? askOnTerminal)(`\nType "approve" to accept the changed ${what}: `);
          if (a === undefined) {
            ctx.out("Approval needs an interactive terminal. Run `mvpb approve` yourself in a terminal.");
            process.exitCode = 1;
            return;
          }
          if (a.trim().toLowerCase() !== "approve") {
            ctx.out("Not approved.");
            process.exitCode = 1;
            return;
          }
          engine.reapprove(st.step);
          ctx.out(`The changed ${what} is approved. Run /mvpb:continue in your coding agent.`);
        }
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
}
