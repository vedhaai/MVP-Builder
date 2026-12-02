import { runGit } from "@mvpb/providers-core";
import { bugStories, finalTestStory, runFinalTesting, writeFinalReport } from "../finaltest.js";
import type { CommandEnv } from "./env.js";

export function registerFinalTestCommands({ ctx, svc, eng, program, tryBoardSync }: CommandEnv): void {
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
}
