import { requiredCheckContext } from "../scaffold.js";
import type { CommandEnv } from "./env.js";

export function registerCiCommands({ program, ctx, svc, eng }: CommandEnv): void {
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
}
