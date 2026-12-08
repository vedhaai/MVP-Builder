import { runGit } from "@mvpb/providers-core";
import { publishHandover } from "../publish.js";
import { completionMessage, writeHandover } from "../handover.js";
import type { CommandEnv } from "./env.js";

export function registerHandoverCommands({ program, ctx, svc, eng, tryBoardSync }: CommandEnv): void {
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
}
