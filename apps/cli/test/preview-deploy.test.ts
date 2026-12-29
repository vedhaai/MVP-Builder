import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { PreviewRecord } from "../src/preview.js";
import { reachHandover, state } from "./flows.js";
import { createWorld, type World } from "./world.js";

let w: World;
beforeEach(async () => {
  w = createWorld();
  process.exitCode = undefined;
  await w.store.set("github", "gho_" + "p".repeat(36));
});
afterEach(() => w.cleanup());

const RG = "rg-team-task-tracker-preview";
const record = () => state(w).setup["preview"] as PreviewRecord | undefined;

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
