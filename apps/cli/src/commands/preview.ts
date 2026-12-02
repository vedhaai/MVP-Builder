import { HttpArm, msalAuth, type Arm } from "../azure.js";
import { deployPreview, destroyPreview, setupPreview, type PreviewDeps, type PreviewRecord } from "../preview.js";
import type { CommandEnv } from "./env.js";

export function registerPreviewCommands({ program, ctx, svc, eng, askOnTerminal }: CommandEnv): void {
  function armFor(): Arm {
    const s = svc();
    if (s.arm) return s.arm;
    const clientId = process.env["MVPB_AZURE_CLIENT_ID"];
    if (!clientId) {
      throw new Error(
        "Azure sign-in needs the MVP Builder Entra app registration. Register a multi-tenant public client app (allow public client flows, delegated Azure Service Management access) and set MVPB_AZURE_CLIENT_ID to its Application (client) ID.",
      );
    }
    return new HttpArm({ token: msalAuth(clientId, (m) => ctx.out(m)).token });
  }

  async function previewDeps(): Promise<PreviewDeps> {
    const s = svc();
    const token = await s.store.get("github");
    if (!token) throw new Error("Not signed in. Run: mvpb login github");
    return { engine: eng(), provider: s.providerFor(token), arm: armFor(), out: ctx.out, ask: ctx.ask ?? askOnTerminal, ...(s.sleep ? { sleep: s.sleep } : {}) };
  }

  const preview = program.command("preview").description("Optional Azure preview deploy (no stored secrets, one resource group, removable)");

  preview
    .command("setup")
    .description("Create the resource group, deploy identity and GitHub variables, after showing exactly what and the cost. Run by the user in a terminal.")
    .option("--subscription <id>", "Azure subscription ID (needed when there are several)")
    .option("--location <region>", "Azure region", "westeurope")
    .action(async (o: { subscription?: string; location: string }) => {
      const state = eng().state;
      if (state.step !== "handover") throw new Error(`The preview is set up after the final review passes (step: ${state.step}).`);
      const outcome = await setupPreview(await previewDeps(), { location: o.location, ...(o.subscription ? { subscriptionId: o.subscription } : {}) });
      if (outcome !== "created") process.exitCode = 1;
    });

  preview
    .command("deploy")
    .description("Run the preview workflow on GitHub and wait for it")
    .option("--wait <minutes>", "how long to wait", (v) => Number(v), 30)
    .action(async (o: { wait: number }) => {
      const r = await deployPreview(await previewDeps(), { waitMs: o.wait * 60_000 });
      if (r.outcome !== "succeeded") process.exitCode = 1;
    });

  preview
    .command("destroy")
    .description("Delete everything the preview created: the resource group and the GitHub variables and environment. Run by the user in a terminal.")
    .action(async () => {
      const outcome = await destroyPreview(await previewDeps());
      if (outcome === "declined" || outcome === "no-terminal") process.exitCode = 1;
    });

  preview
    .command("status")
    .description("What the preview is")
    .action(() => {
      const rec = eng().state.setup["preview"] as PreviewRecord | undefined;
      if (!rec) {
        ctx.out("No preview is set up.");
        return;
      }
      const d = rec.lastDeploy;
      ctx.out(
        `Preview: resource group ${rec.resourceGroup} (${rec.location}) in subscription ${rec.subscriptionId}. ` +
          (d ? `Last deploy ${d.status} on ${d.at.slice(0, 10)}${d.url ? `: ${d.url}` : ""}.` : "Not deployed yet."),
      );
    });
}
