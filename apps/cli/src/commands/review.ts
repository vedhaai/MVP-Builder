import type { CommandEnv } from "./env.js";

export function registerReviewCommands({ program, ctx, eng, askOnTerminal }: CommandEnv): void {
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

}
