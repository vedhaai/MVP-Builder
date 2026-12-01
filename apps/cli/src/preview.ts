import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Engine } from "@mvpb/core";
import type { Provider, RepoRef } from "@mvpb/providers-core";
import { CONTRIBUTOR_ROLE, type Arm, type Subscription } from "./azure.js";

/**
 * Optional preview deploy (spec section 16). No stored secrets: the repo gets only identifiers
 * (client, tenant, subscription IDs) as variables, and signs in to Azure with GitHub's OIDC token
 * through a federated credential. Everything created lives in ONE resource group, and the identity
 * can only act on that group. `destroy` removes it all.
 */

export const PREVIEW_ENV = "preview";
export const PREVIEW_WORKFLOW = "preview.yml";

export interface PreviewPlan {
  subscription: Subscription;
  location: string;
  resourceGroup: string;
  identityName: string;
  roleScope: string;
  federated: { name: string; subject: string }[];
  repo: RepoRef;
  variables: string[];
  cost: { items: { what: string; usd: [number, number] }[]; total: [number, number] };
}

export interface PreviewRecord {
  subscriptionId: string;
  tenantId: string;
  location: string;
  resourceGroup: string;
  identityName: string;
  clientId?: string;
  principalId?: string;
  roleAssignmentId?: string;
  federated: string[];
  environment: string;
  variables: string[];
  repo: RepoRef;
  createdAt: string;
  lastDeploy?: { status: "succeeded" | "failed"; runUrl: string; at: string; url?: string };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** A rough monthly figure so the user is not surprised. Prices vary by region and change. */
export function estimateCost(): PreviewPlan["cost"] {
  const items: PreviewPlan["cost"]["items"] = [
    { what: "Azure Database for PostgreSQL flexible server (Burstable B1ms, 32 GB)", usd: [13, 17] },
    { what: "Azure Container Registry (Basic)", usd: [5, 5] },
    { what: "Azure Container Apps for web and API (scale to zero)", usd: [0, 5] },
    { what: "Log Analytics workspace (small, pay as you go)", usd: [0, 3] },
  ];
  return { items, total: [items.reduce((a, i) => a + i.usd[0], 0), items.reduce((a, i) => a + i.usd[1], 0)] };
}

export function planPreview(i: { name: string; owner: string; repoName: string; subscription: Subscription; location: string; repoIds?: { repoId: number; ownerId: number } }): PreviewPlan {
  const base = slug(i.name);
  const resourceGroup = `rg-${base}-preview`;
  // GitHub may put the classic or the immutable (numeric ID) form in the token's subject, so both are trusted;
  // both are bound to this one repository and the "preview" environment.
  const federated = [{ name: "fc-github-env-preview", subject: `repo:${i.owner}/${i.repoName}:environment:${PREVIEW_ENV}` }];
  if (i.repoIds) {
    federated.push({
      name: "fc-github-env-preview-ids",
      subject: `repo:${i.owner}@${i.repoIds.ownerId}/${i.repoName}@${i.repoIds.repoId}:environment:${PREVIEW_ENV}`,
    });
  }
  return {
    subscription: i.subscription,
    location: i.location,
    resourceGroup,
    identityName: `id-${base}-preview-deploy`,
    roleScope: `/subscriptions/${i.subscription.id}/resourceGroups/${resourceGroup}`,
    federated,
    repo: { owner: i.owner, name: i.repoName },
    variables: ["AZURE_CLIENT_ID", "AZURE_TENANT_ID", "AZURE_SUBSCRIPTION_ID", "AZURE_RESOURCE_GROUP", "AZURE_LOCATION"],
    cost: estimateCost(),
  };
}

/** Exactly what will be created, in words the user can approve. */
export function describePlan(p: PreviewPlan): string {
  return [
    `Preview deploy to Azure subscription "${p.subscription.name}" (${p.subscription.id}), region ${p.location}.`,
    "",
    "This will create:",
    `  1. Resource group  ${p.resourceGroup}   (everything else lives in it)`,
    `  2. Managed identity  ${p.identityName}   (the deploy identity; it holds no password)`,
    `  3. Role assignment  Contributor on ${p.roleScope} ONLY (nothing else in your subscription)`,
    ...p.federated.map((f, i) => `  ${4 + i}. Federated credential  ${f.name}: GitHub Actions of ${p.repo.owner}/${p.repo.name}, environment "${PREVIEW_ENV}", may sign in as that identity`),
    `  ${4 + p.federated.length}. On GitHub (${p.repo.owner}/${p.repo.name}): environment "${PREVIEW_ENV}" and these repository VARIABLES (identifiers, not secrets): ${p.variables.join(", ")}`,
    "",
    "A later `mvpb preview deploy` then creates a PostgreSQL server, a container registry and two container apps inside that resource group.",
    `Estimated cost while it exists: about $${p.cost.total[0]} to $${p.cost.total[1]} per month (an estimate; check the Azure pricing calculator).`,
    ...p.cost.items.map((c) => `    - ${c.what}: $${c.usd[0]}${c.usd[1] !== c.usd[0] ? ` to $${c.usd[1]}` : ""}`),
    "",
    "No secrets are stored anywhere. `mvpb preview destroy` removes all of it.",
  ].join("\n");
}

/** What an administrator can run when the user may not create role assignments. */
export function adminSteps(p: PreviewPlan): string {
  return [
    "You need Owner or User Access Administrator rights on the subscription to create the role assignment. Ask an administrator to run:",
    "",
    `  az group create --name ${p.resourceGroup} --location ${p.location} --subscription ${p.subscription.id}`,
    `  az identity create --name ${p.identityName} --resource-group ${p.resourceGroup} --subscription ${p.subscription.id}`,
    `  az role assignment create --assignee-object-id <the identity principalId> --assignee-principal-type ServicePrincipal --role Contributor --scope ${p.roleScope}`,
    ...p.federated.map((f) => `  az identity federated-credential create --name ${f.name} --identity-name ${p.identityName} --resource-group ${p.resourceGroup} --issuer https://token.actions.githubusercontent.com --subject "${f.subject}" --audiences api://AzureADTokenExchange`),
    "",
    `Then set these variables on ${p.repo.owner}/${p.repo.name} (Settings, Secrets and variables, Actions, Variables) and create the "${PREVIEW_ENV}" environment: ${p.variables.join(", ")}.`,
    "Or skip the preview deploy: the handover includes a local run guide.",
  ].join("\n");
}

export interface PreviewDeps {
  engine: Engine;
  provider: Provider;
  arm: Arm;
  out: (line: string) => void;
  ask: (prompt: string) => Promise<string | undefined>;
  sleep?: (ms: number) => Promise<void>;
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type SetupOutcome = "created" | "declined" | "no-terminal" | "needs-admin" | "unsupported";

/** Show the plan, get the user's typed approval, then create it step by step (each step safe to repeat). */
export async function setupPreview(d: PreviewDeps, opts: { subscriptionId?: string; location: string }): Promise<SetupOutcome> {
  const state = d.engine.state;
  const layout = String(state.setup["layout"]);
  if (state.setup["backend"] === "none") {
    d.out("The preview deploy is for full-stack apps (it creates a database and two containers). A static website needs none of that: upload its build output to any static host, as the run guide in the handover explains.");
    return "unsupported";
  }
  if (layout !== "monorepo") {
    d.out("The preview deploy supports the monorepo layout for now. Use the local run guide in the handover for a separate-repos build.");
    return "unsupported";
  }
  const repos = state.setup["repos"] as Record<string, { owner: string; name: string; dir?: string }>;
  const main = repos["main"]!;
  // The deploy files are part of the app the agent scaffolded, not shipped by the CLI: no files, no preview.
  const mainDir = join(d.engine.root, main.dir ?? main.name);
  if (!existsSync(join(mainDir, ".github", "workflows", PREVIEW_WORKFLOW)) || !existsSync(join(mainDir, "infra", "preview.bicep"))) {
    d.out(`The preview deploy needs ${PREVIEW_WORKFLOW} and infra/preview.bicep in the repo, and this build does not have them (the app uses ${String(state.setup["backend"])} with ${String(state.setup["database"])}). Use the local run guide in the handover, or ask your coding agent to add them.`);
    return "unsupported";
  }
  const existing = state.setup["preview"] as PreviewRecord | undefined;

  const subs = await d.arm.listSubscriptions();
  const sub = opts.subscriptionId ? subs.find((s) => s.id === opts.subscriptionId) : subs.length === 1 ? subs[0] : undefined;
  if (!sub) {
    throw new Error(
      subs.length === 0
        ? "That account has no enabled Azure subscription."
        : opts.subscriptionId
          ? `Subscription ${opts.subscriptionId} was not found for this account.`
          : `Several subscriptions are available; choose one with --subscription <id>:\n${subs.map((s) => `  ${s.id}  ${s.name}`).join("\n")}`,
    );
  }
  const repoIds = await d.provider.repoIds({ owner: main.owner, name: main.name });
  const plan = planPreview({ name: String(state.setup["name"]), owner: main.owner, repoName: main.name, subscription: sub, location: opts.location, repoIds });

  d.out(describePlan(plan));
  if (existing) d.out(`\nA preview already exists (resource group ${existing.resourceGroup}); this run only fills in what is missing.`);
  const can = await d.arm.canAssignRoles(sub.id);
  if (can === false) {
    d.out(`\n${adminSteps(plan)}`);
    return "needs-admin";
  }

  const answer = await d.ask('\nType "create" to create these resources: ');
  if (answer === undefined) {
    d.out("Creating Azure resources needs your approval in an interactive terminal. Run `mvpb preview setup` yourself in a terminal.");
    return "no-terminal";
  }
  if (answer.trim().toLowerCase() !== "create") {
    d.out("Nothing was created.");
    return "declined";
  }

  const record: PreviewRecord = existing ?? {
    subscriptionId: sub.id, tenantId: sub.tenantId, location: plan.location, resourceGroup: plan.resourceGroup, identityName: plan.identityName,
    federated: [], environment: PREVIEW_ENV, variables: [], repo: plan.repo, createdAt: new Date().toISOString(),
  };
  const save = () => d.engine.updateSetup({ preview: record });

  const rg = await d.arm.ensureResourceGroup(sub.id, plan.resourceGroup, plan.location, { "managed-by": "mvp-builder", product: String(state.setup["name"]) });
  save();
  // when the permission could not be checked up front, check on the (still empty) group before building more
  if (can === undefined && (await d.arm.canAssignRoles(sub.id, plan.resourceGroup)) === false) {
    if (rg.created) await d.arm.deleteResourceGroup(sub.id, plan.resourceGroup);
    d.engine.updateSetup({ preview: existing });
    d.out(`\nYou may not create role assignments here. The empty resource group was removed again.\n${adminSteps(plan)}`);
    return "needs-admin";
  }

  const id = await d.arm.ensureIdentity(sub.id, plan.resourceGroup, plan.identityName, plan.location);
  Object.assign(record, { clientId: id.clientId, principalId: id.principalId, tenantId: id.tenantId });
  save();
  record.roleAssignmentId = await d.arm.ensureRoleAssignment(plan.roleScope, id.principalId, CONTRIBUTOR_ROLE);
  save();
  for (const f of plan.federated) {
    await d.arm.ensureFederatedCredential(sub.id, plan.resourceGroup, plan.identityName, f.name, f.subject);
    if (!record.federated.includes(f.name)) record.federated.push(f.name);
    save();
  }

  await d.provider.ensureEnvironment(plan.repo, PREVIEW_ENV);
  const values: Record<string, string> = {
    AZURE_CLIENT_ID: id.clientId, AZURE_TENANT_ID: id.tenantId, AZURE_SUBSCRIPTION_ID: sub.id,
    AZURE_RESOURCE_GROUP: plan.resourceGroup, AZURE_LOCATION: plan.location,
  };
  for (const [k, v] of Object.entries(values)) {
    await d.provider.setRepoVariable(plan.repo, k, v);
    if (!record.variables.includes(k)) record.variables.push(k);
  }
  save();
  d.out(`\nCreated. Next: mvpb preview deploy (about 10 to 15 minutes), or mvpb handover to finish without it.`);
  return "created";
}

export type DeployOutcome = "succeeded" | "failed" | "timeout";

/** Run the repo's preview workflow and wait for it. A failed deploy never touches the previous one. */
export async function deployPreview(d: PreviewDeps, opts: { waitMs?: number; pollMs?: number }): Promise<{ outcome: DeployOutcome; url?: string; runUrl?: string }> {
  const rec = d.engine.state.setup["preview"] as PreviewRecord | undefined;
  if (!rec) throw new Error("There is no preview set up. Run: mvpb preview setup");
  const sleep = d.sleep ?? sleepReal;
  const before = await d.provider.latestWorkflowRun(rec.repo, PREVIEW_WORKFLOW);
  await d.provider.dispatchWorkflow(rec.repo, PREVIEW_WORKFLOW, "main");
  d.out(`Started the ${PREVIEW_WORKFLOW} workflow on ${rec.repo.owner}/${rec.repo.name}.`);

  const deadline = Date.now() + (opts.waitMs ?? 30 * 60_000);
  let run = before;
  for (;;) {
    await sleep(opts.pollMs ?? 15_000);
    const latest = await d.provider.latestWorkflowRun(rec.repo, PREVIEW_WORKFLOW);
    if (latest && latest.id !== before?.id) run = latest;
    if (run && run.id !== before?.id && run.status === "completed") break;
    if (Date.now() > deadline) {
      d.out("Still running. Check the workflow run on GitHub, then run mvpb preview deploy again.");
      return { outcome: "timeout", ...(run ? { runUrl: run.url } : {}) };
    }
  }
  const at = new Date().toISOString();
  if (run!.conclusion !== "success") {
    const kept = rec.lastDeploy?.status === "succeeded" ? `The previous deployment is still running${rec.lastDeploy.url ? ` at ${rec.lastDeploy.url}` : ""}.` : "Nothing was deployed.";
    d.engine.updateSetup({ preview: { ...rec, lastDeploy: { status: "failed", runUrl: run!.url, at, ...(rec.lastDeploy?.url ? { url: rec.lastDeploy.url } : {}) } } });
    d.out(`The deploy failed: ${run!.url}\n${kept} Fix the cause and run mvpb preview deploy again.`);
    return { outcome: "failed", runUrl: run!.url };
  }
  const url = await d.arm.containerAppUrl(rec.subscriptionId, rec.resourceGroup, "web");
  d.engine.updateSetup({ preview: { ...rec, lastDeploy: { status: "succeeded", runUrl: run!.url, at, ...(url ? { url } : {}) } } });
  d.out(url ? `Deployed: ${url}` : `Deployed. Find the web address in the Azure portal (resource group ${rec.resourceGroup}); ${run!.url}`);
  return { outcome: "succeeded", ...(url ? { url } : {}), runUrl: run!.url };
}

export type DestroyOutcome = "destroyed" | "declined" | "no-terminal" | "nothing";

/** Remove everything the CLI created: the resource group (and so the identity, role and credentials) and the GitHub bits. */
export async function destroyPreview(d: PreviewDeps): Promise<DestroyOutcome> {
  const rec = d.engine.state.setup["preview"] as PreviewRecord | undefined;
  if (!rec) {
    d.out("There is no preview to destroy.");
    return "nothing";
  }
  d.out(
    [
      "This will delete:",
      `  - the resource group ${rec.resourceGroup} in subscription ${rec.subscriptionId}, with EVERYTHING in it (database, registry, container apps, the deploy identity, its role assignment and credentials)`,
      `  - on GitHub (${rec.repo.owner}/${rec.repo.name}): the "${rec.environment}" environment and the variables ${rec.variables.join(", ") || "(none)"}`,
    ].join("\n"),
  );
  const answer = await d.ask('\nType "destroy" to delete them: ');
  if (answer === undefined) {
    d.out("Deleting needs your approval in an interactive terminal. Run `mvpb preview destroy` yourself in a terminal.");
    return "no-terminal";
  }
  if (answer.trim().toLowerCase() !== "destroy") {
    d.out("Nothing was deleted.");
    return "declined";
  }
  await d.arm.deleteResourceGroup(rec.subscriptionId, rec.resourceGroup); // a group that is already gone is fine
  for (const v of rec.variables) await d.provider.deleteRepoVariable(rec.repo, v);
  await d.provider.deleteEnvironment(rec.repo, rec.environment);
  d.engine.updateSetup({ preview: undefined });
  d.out("The preview is gone: Azure resources, GitHub variables and environment.");
  return "destroyed";
}
