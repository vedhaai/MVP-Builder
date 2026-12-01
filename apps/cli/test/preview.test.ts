import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { saveState } from "@mvpb/core";
import { buildProgram } from "../src/program.js";
import { CONTRIBUTOR_ROLE } from "../src/azure.js";
import type { PreviewRecord } from "../src/preview.js";
import { ref, reachHandover, state } from "./flows.js";
import { createWorld, type World } from "./world.js";

let w: World;
beforeEach(async () => {
  w = createWorld();
  process.exitCode = undefined;
  await w.store.set("github", "gho_" + "p".repeat(36));
});
afterEach(() => w.cleanup());

const RG = "rg-team-task-tracker-preview";
const SCOPE = `/subscriptions/sub-1111/resourceGroups/${RG}`;
const record = () => state(w).setup["preview"] as PreviewRecord | undefined;
const nothingCreated = () => {
  expect(w.arm.groups.size).toBe(0);
  expect(w.arm.calls.filter((c) => c.startsWith("ensure"))).toEqual([]);
  expect(record()).toBeUndefined();
};

describe("preview setup: consent first, then exactly what was shown", () => {
  beforeEach(async () => {
    await reachHandover(w);
    w.answer.value = "create";
  });

  test("shows every resource, the scope, the cost and where the secrets are not, before asking", async () => {
    w.answer.value = undefined;
    await w.run("preview", "setup");
    const out = w.all();
    for (const needle of [
      'Azure subscription "Dev subscription" (sub-1111), region westeurope',
      `Resource group  ${RG}`,
      "Managed identity  id-team-task-tracker-preview-deploy",
      `Contributor on ${SCOPE} ONLY`,
      "Federated credential  fc-github-env-preview",
      'environment "preview"',
      "AZURE_CLIENT_ID, AZURE_TENANT_ID, AZURE_SUBSCRIPTION_ID, AZURE_RESOURCE_GROUP, AZURE_LOCATION",
      "about $18 to $30 per month",
      "PostgreSQL flexible server",
      "No secrets are stored anywhere",
      "mvpb preview destroy",
    ]) {
      expect(out, needle).toContain(needle);
    }
  });

  test("an agent's shell cannot approve: no terminal means nothing is created", async () => {
    w.answer.value = undefined;
    await w.run("preview", "setup");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("interactive terminal");
    nothingCreated();
  });

  test("anything but the typed word creates nothing", async () => {
    w.answer.value = "yes";
    await w.run("preview", "setup");
    expect(w.last()).toBe("Nothing was created.");
    expect(process.exitCode).toBe(1);
    nothingCreated();
  });

  test("approved: a resource group, an identity, Contributor on that group only, and two federated credentials", async () => {
    await w.run("preview", "setup");
    expect(process.exitCode).toBeUndefined();
    expect(w.last()).toContain("Created. Next: mvpb preview deploy");

    expect([...w.arm.groups.keys()]).toEqual([`sub-1111/${RG}`]);
    expect(w.arm.groups.get(`sub-1111/${RG}`)).toMatchObject({ location: "westeurope", tags: { "managed-by": "mvp-builder", product: "team-task-tracker" } });
    const id = [...w.arm.identities.values()][0]!;
    expect(id.id).toContain(`/resourceGroups/${RG}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-team-task-tracker-preview-deploy`);

    // the only role assignment is Contributor, scoped to the one resource group
    expect(w.arm.roles).toHaveLength(1);
    expect(w.arm.roles[0]).toMatchObject({ scope: SCOPE, principalId: id.principalId, role: CONTRIBUTOR_ROLE });

    // GitHub may use either subject format; both are bound to this repo and the preview environment
    expect(w.arm.creds).toEqual([
      { identity: "id-team-task-tracker-preview-deploy", name: "fc-github-env-preview", subject: "repo:alice/team-task-tracker:environment:preview" },
      { identity: "id-team-task-tracker-preview-deploy", name: "fc-github-env-preview-ids", subject: "repo:alice@2005/team-task-tracker@1017:environment:preview" },
    ]);
  });

  test("GitHub gets an environment and identifiers as variables: no secret of any kind", async () => {
    await w.run("preview", "setup");
    const vars = w.provider.variables.get("alice/team-task-tracker")!;
    const id = [...w.arm.identities.values()][0]!;
    expect(Object.fromEntries(vars)).toEqual({
      AZURE_CLIENT_ID: id.clientId,
      AZURE_TENANT_ID: "tenant-2222",
      AZURE_SUBSCRIPTION_ID: "sub-1111",
      AZURE_RESOURCE_GROUP: RG,
      AZURE_LOCATION: "westeurope",
    });
    expect([...vars.keys()].some((k) => /secret|password|key|token/i.test(k))).toBe(false);
    expect(w.provider.environments.get("alice/team-task-tracker")).toEqual(new Set(["preview"]));
    // nothing token-shaped anywhere the agent can see, and the GitHub token never went to Azure
    expect(w.all()).not.toContain("gho_");
    expect(JSON.stringify([...w.arm.calls])).not.toContain("gho_");
  });

  test("everything is recorded so it can be removed, and running it again changes nothing", async () => {
    await w.run("preview", "setup");
    const first = record()!;
    expect(first).toMatchObject({ subscriptionId: "sub-1111", resourceGroup: RG, location: "westeurope", environment: "preview", repo: ref });
    expect(first.federated).toEqual(["fc-github-env-preview", "fc-github-env-preview-ids"]);
    expect(first.variables).toHaveLength(5);
    expect(first.roleAssignmentId).toContain(SCOPE);

    w.lines.length = 0;
    await w.run("preview", "setup");
    expect(w.all()).toContain("A preview already exists");
    expect(w.arm.groups.size).toBe(1);
    expect(w.arm.roles).toHaveLength(1);
    expect(w.arm.creds).toHaveLength(2);
    expect(record()!.createdAt).toBe(first.createdAt);
  });

  test("a user who may not create role assignments gets the steps for an administrator, and nothing is created", async () => {
    w.arm.canAssign = false;
    await w.run("preview", "setup");
    expect(process.exitCode).toBe(1);
    expect(w.all()).toContain("Owner or User Access Administrator");
    expect(w.all()).toContain(`az group create --name ${RG}`);
    expect(w.all()).toContain(`az role assignment create`);
    expect(w.all()).toContain(`--scope ${SCOPE}`);
    expect(w.all()).toContain("--subject \"repo:alice/team-task-tracker:environment:preview\"");
    expect(w.all()).toContain("Or skip the preview deploy");
    nothingCreated();
  });

  test("when the subscription-level check cannot tell, the empty group is checked and removed again if it fails", async () => {
    w.arm.canAssign = undefined;
    w.arm.canAssignInGroup = false;
    await w.run("preview", "setup");
    expect(process.exitCode).toBe(1);
    expect(w.all()).toContain("The empty resource group was removed again");
    expect(w.arm.calls).toContain(`deleteResourceGroup ${RG}`);
    expect(w.arm.groups.size).toBe(0);
    expect(w.arm.identities.size).toBe(0);
    expect(w.arm.roles).toHaveLength(0);
    expect(w.provider.variables.get("alice/team-task-tracker")?.size ?? 0).toBe(0);
    expect(record()).toBeUndefined();
  });

  test("several subscriptions need a choice; an unknown one is refused", async () => {
    w.arm.subs = [{ id: "sub-1111", name: "Dev", tenantId: "t" }, { id: "sub-9999", name: "Prod", tenantId: "t" }];
    await expect(w.run("preview", "setup")).rejects.toThrow(/choose one with --subscription/);
    await expect(w.run("preview", "setup", "--subscription", "nope")).rejects.toThrow(/was not found/);
    nothingCreated();
    await w.run("preview", "setup", "--subscription", "sub-9999", "--location", "northeurope");
    expect(w.arm.groups.get(`sub-9999/${RG}`)).toMatchObject({ location: "northeurope" });
    expect(w.provider.variables.get("alice/team-task-tracker")!.get("AZURE_LOCATION")).toBe("northeurope");
  });
});

describe("preview preconditions", () => {
  test("not before the final review passes", async () => {
    await w.reachBuild();
    await expect(w.run("preview", "setup")).rejects.toThrow(/after the final review passes/);
  });

  test("separate repos are not supported yet and say so, creating nothing", async () => {
    await w.reachBuild("separate");
    saveState(w.root, { ...state(w), step: "handover" });
    await w.run("preview", "setup");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("supports the monorepo layout for now");
    expect(w.arm.calls).toEqual([]);
  });

  test("a static website has no preview deploy and is pointed at static hosting, creating nothing", async () => {
    await reachHandover(w);
    const s = state(w);
    saveState(w.root, { ...s, setup: { ...s.setup, backend: "none", database: "none" } });
    await w.run("preview", "setup");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("static host");
    expect(w.arm.calls).toEqual([]);
  });

  test("signing in to Azure needs the app registration, and says how to get it", async () => {
    await reachHandover(w);
    const { arm: _arm, ...withoutArm } = w.services();
    void _arm;
    const p = buildProgram({ root: w.root, out: () => {}, services: withoutArm });
    delete process.env["MVPB_AZURE_CLIENT_ID"];
    await expect(p.parseAsync(["node", "mvpb", "preview", "setup"])).rejects.toThrow(/MVPB_AZURE_CLIENT_ID/);
  });
});

describe("preview deploy", () => {
  beforeEach(async () => {
    await reachHandover(w);
    w.answer.value = "create";
    await w.run("preview", "setup");
    w.lines.length = 0;
  });

  /** The workflow finishes as soon as it is started. */
  const workflowEnds = (conclusion: "success" | "failure", id = 7) => {
    w.provider.dispatchWorkflow = async (repo, file, branch) => {
      w.provider.dispatched.push({ repo: `${repo.owner}/${repo.name}`, file, ref: branch });
      w.provider.workflowRun = { id, status: "completed", conclusion, url: `https://github.com/alice/team-task-tracker/actions/runs/${id}` };
    };
  };

  test("runs the preview workflow on main and reports the address", async () => {
    workflowEnds("success");
    await w.run("preview", "deploy");
    expect(w.provider.dispatched).toEqual([{ repo: "alice/team-task-tracker", file: "preview.yml", ref: "main" }]);
    expect(w.all()).toContain("Deployed: https://web.happy-tree-123.westeurope.azurecontainerapps.io");
    expect(record()!.lastDeploy).toMatchObject({ status: "succeeded", url: "https://web.happy-tree-123.westeurope.azurecontainerapps.io" });
    await w.run("preview", "status");
    expect(w.last()).toContain("Last deploy succeeded");
  });

  test("a failed deploy is reported, marked failed, and the previous deployment is left alone", async () => {
    workflowEnds("success", 7);
    await w.run("preview", "deploy");
    const goodUrl = record()!.lastDeploy!.url!;

    workflowEnds("failure", 8);
    process.exitCode = undefined;
    await w.run("preview", "deploy");
    expect(process.exitCode).toBe(1);
    expect(w.last()).toContain("The deploy failed: https://github.com/alice/team-task-tracker/actions/runs/8");
    expect(w.last()).toContain(`The previous deployment is still running at ${goodUrl}`);
    expect(record()!.lastDeploy).toMatchObject({ status: "failed", url: goodUrl });
    expect(w.arm.groups.size).toBe(1); // nothing was torn down
  });

  test("a first deploy that fails says that nothing was deployed", async () => {
    workflowEnds("failure");
    await w.run("preview", "deploy");
    expect(w.last()).toContain("Nothing was deployed");
    expect(record()!.lastDeploy).toMatchObject({ status: "failed" });
  });

  test("a workflow that is still running when the wait ends is not a failure", async () => {
    w.provider.dispatchWorkflow = async () => {
      w.provider.workflowRun = { id: 9, status: "in_progress", conclusion: null, url: "https://github.com/alice/team-task-tracker/actions/runs/9" };
    };
    process.exitCode = undefined;
    await w.run("preview", "deploy", "--wait", "0.001");
    expect(w.last()).toContain("Still running");
    expect(process.exitCode).toBe(1);
    expect(record()!.lastDeploy).toBeUndefined();
  });

  test("needs a preview to exist", async () => {
    w.answer.value = "destroy"; // remove the one the setup created above
    await w.run("preview", "destroy");
    await expect(w.run("preview", "deploy")).rejects.toThrow(/no preview set up/);
  });
});

describe("preview destroy: removes everything the CLI created", () => {
  beforeEach(async () => {
    await reachHandover(w);
    w.answer.value = "create";
    await w.run("preview", "setup");
    w.lines.length = 0;
  });

  test("lists what will go and needs the word typed in a terminal", async () => {
    w.answer.value = undefined;
    await w.run("preview", "destroy");
    expect(w.all()).toContain(`the resource group ${RG}`);
    expect(w.all()).toContain("EVERYTHING in it");
    expect(w.all()).toContain("AZURE_CLIENT_ID");
    expect(process.exitCode).toBe(1);
    expect(w.arm.groups.size).toBe(1);

    w.answer.value = "yes";
    process.exitCode = undefined;
    await w.run("preview", "destroy");
    expect(w.last()).toBe("Nothing was deleted.");
    expect(w.arm.groups.size).toBe(1);
    expect(record()).toBeDefined();
  });

  test("destroy removes the group (and with it the identity, role and credentials), the variables and the environment", async () => {
    w.answer.value = "destroy";
    await w.run("preview", "destroy");
    expect(w.last()).toContain("The preview is gone");
    expect(w.arm.calls).toContain(`deleteResourceGroup ${RG}`);
    expect(w.arm.groups.size).toBe(0);
    expect(w.arm.identities.size).toBe(0);
    expect(w.arm.roles).toHaveLength(0);
    expect(w.arm.creds).toHaveLength(0);
    expect(w.provider.variables.get("alice/team-task-tracker")!.size).toBe(0);
    expect(w.provider.environments.get("alice/team-task-tracker")!.size).toBe(0);
    expect(record()).toBeUndefined();
  });

  test("it is safe to run again, and still cleans GitHub when the Azure group is already gone", async () => {
    w.arm.groups.clear(); // someone deleted it in the portal
    w.answer.value = "destroy";
    await w.run("preview", "destroy");
    expect(w.provider.variables.get("alice/team-task-tracker")!.size).toBe(0);
    expect(record()).toBeUndefined();
    await w.run("preview", "destroy");
    expect(w.last()).toBe("There is no preview to destroy.");
  });

  test("setting it up again after destroying works from scratch", async () => {
    w.answer.value = "destroy";
    await w.run("preview", "destroy");
    w.answer.value = "create";
    await w.run("preview", "setup");
    expect(w.arm.groups.size).toBe(1);
    expect(record()!.variables).toHaveLength(5);
  });
});
