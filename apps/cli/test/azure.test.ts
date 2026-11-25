import { describe, expect, test } from "vitest";
import {
  ArmError,
  CONTRIBUTOR_ROLE,
  HttpArm,
  permitsRoleAssignmentWrite,
  roleAssignmentName,
} from "../src/azure.js";

interface Req {
  method: string;
  url: string;
  body?: unknown;
  auth: string | null;
}

/** A scripted Azure: each call takes the next canned response and is recorded. */
function arm(responses: (Response | ((r: Req) => Response))[], sleeps: number[] = []) {
  const reqs: Req[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const r: Req = {
      method: init?.method ?? "GET",
      url,
      auth: new Headers(init?.headers).get("authorization"),
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    };
    reqs.push(r);
    const next = responses.shift();
    if (!next) throw new Error(`unexpected request ${r.method} ${r.url}`);
    return typeof next === "function" ? next(r) : next;
  }) as typeof fetch;
  return { arm: new HttpArm({ token: async () => "tok-abc", fetch: f, sleep: async (ms) => void sleeps.push(ms) }), reqs };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("permissions", () => {
  test("Owner and User Access Administrator may write role assignments", () => {
    expect(permitsRoleAssignmentWrite([{ actions: ["*"], notActions: [] }])).toBe(true);
    expect(permitsRoleAssignmentWrite([{ actions: ["Microsoft.Authorization/*"] }])).toBe(true);
    expect(permitsRoleAssignmentWrite([{ actions: ["Microsoft.Authorization/roleAssignments/*"] }])).toBe(true);
  });

  test("Contributor does not: it has * but excludes Microsoft.Authorization writes", () => {
    const contributor = [{ actions: ["*"], notActions: ["Microsoft.Authorization/*/Delete", "Microsoft.Authorization/*/Write", "Microsoft.Authorization/elevateAccess/Action"] }];
    expect(permitsRoleAssignmentWrite(contributor)).toBe(false);
  });

  test("Reader and nothing at all do not; a second entry can grant it", () => {
    expect(permitsRoleAssignmentWrite([{ actions: ["*/read"], notActions: [] }])).toBe(false);
    expect(permitsRoleAssignmentWrite([])).toBe(false);
    expect(permitsRoleAssignmentWrite([{ actions: ["*"], notActions: ["Microsoft.Authorization/*/Write"] }, { actions: ["Microsoft.Authorization/roleAssignments/write"] }])).toBe(true);
  });

  test("pattern matching ignores case and treats dots literally", () => {
    expect(permitsRoleAssignmentWrite([{ actions: ["microsoft.authorization/ROLEASSIGNMENTS/write"] }])).toBe(true);
    expect(permitsRoleAssignmentWrite([{ actions: ["MicrosoftXAuthorization/*"] }])).toBe(false);
  });
});

describe("role assignment names", () => {
  test("are a stable GUID per scope, principal and role, so a repeat is the same request", () => {
    const a = roleAssignmentName("/subscriptions/s/resourceGroups/rg", "p1", CONTRIBUTOR_ROLE);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(roleAssignmentName("/subscriptions/s/resourceGroups/rg", "p1", CONTRIBUTOR_ROLE)).toBe(a);
    expect(roleAssignmentName("/subscriptions/s/resourceGroups/other", "p1", CONTRIBUTOR_ROLE)).not.toBe(a);
    expect(roleAssignmentName("/subscriptions/s/resourceGroups/rg", "p2", CONTRIBUTOR_ROLE)).not.toBe(a);
  });
});

describe("HttpArm requests", () => {
  test("lists enabled subscriptions, following pages, with the bearer token", async () => {
    const { arm: a, reqs } = arm([
      json(200, { value: [{ subscriptionId: "s1", displayName: "One", tenantId: "t", state: "Enabled" }, { subscriptionId: "s2", displayName: "Old", tenantId: "t", state: "Disabled" }], nextLink: "https://management.azure.com/subscriptions?page=2" }),
      json(200, { value: [{ subscriptionId: "s3", displayName: "Three", tenantId: "t", state: "Enabled" }] }),
    ]);
    expect(await a.listSubscriptions()).toEqual([{ id: "s1", name: "One", tenantId: "t" }, { id: "s3", name: "Three", tenantId: "t" }]);
    expect(reqs[0]).toMatchObject({ method: "GET", url: "https://management.azure.com/subscriptions?api-version=2022-12-01", auth: "Bearer tok-abc" });
    expect(reqs[1]!.url).toBe("https://management.azure.com/subscriptions?page=2");
  });

  test("creates a resource group with tags, and reports whether it was new", async () => {
    const { arm: a, reqs } = arm([json(201, { id: "/subscriptions/s/resourceGroups/rg" }), json(200, { id: "/subscriptions/s/resourceGroups/rg" })]);
    expect(await a.ensureResourceGroup("s", "rg", "westeurope", { product: "x" })).toEqual({ id: "/subscriptions/s/resourceGroups/rg", created: true });
    expect((await a.ensureResourceGroup("s", "rg", "westeurope", {})).created).toBe(false);
    expect(reqs[0]).toMatchObject({ method: "PUT", url: "https://management.azure.com/subscriptions/s/resourcegroups/rg?api-version=2021-04-01", body: { location: "westeurope", tags: { product: "x" } } });
  });

  test("creates the identity and returns its client, principal and tenant IDs", async () => {
    const { arm: a, reqs } = arm([json(201, { id: "/x/id", properties: { clientId: "c", principalId: "p", tenantId: "t" } })]);
    expect(await a.ensureIdentity("s", "rg", "id-1", "westeurope")).toEqual({ id: "/x/id", clientId: "c", principalId: "p", tenantId: "t" });
    expect(reqs[0]).toMatchObject({
      method: "PUT",
      url: "https://management.azure.com/subscriptions/s/resourceGroups/rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-1?api-version=2024-11-30",
      body: { location: "westeurope" },
    });
  });

  test("assigns Contributor scoped to the resource group, as a service principal", async () => {
    const scope = "/subscriptions/s/resourceGroups/rg";
    const { arm: a, reqs } = arm([json(201, { id: `${scope}/providers/Microsoft.Authorization/roleAssignments/x` })]);
    await a.ensureRoleAssignment(scope, "principal-1", CONTRIBUTOR_ROLE);
    const name = roleAssignmentName(scope, "principal-1", CONTRIBUTOR_ROLE);
    expect(reqs[0]).toMatchObject({
      method: "PUT",
      url: `https://management.azure.com${scope}/providers/Microsoft.Authorization/roleAssignments/${name}?api-version=2022-04-01`,
      body: { properties: { roleDefinitionId: `/subscriptions/s/providers/Microsoft.Authorization/roleDefinitions/${CONTRIBUTOR_ROLE}`, principalId: "principal-1", principalType: "ServicePrincipal" } },
    });
    expect(JSON.stringify(reqs[0]!.body)).not.toContain("*"); // never a wildcard scope
  });

  test("an assignment that already exists (409) is success; any other error is not", async () => {
    const scope = "/subscriptions/s/resourceGroups/rg";
    const a = arm([json(409, { error: { code: "RoleAssignmentExists", message: "exists" } })]).arm;
    expect(await a.ensureRoleAssignment(scope, "p", CONTRIBUTOR_ROLE)).toContain("/roleAssignments/");
    const b = arm([json(403, { error: { code: "AuthorizationFailed", message: "no rights" } })]).arm;
    await expect(b.ensureRoleAssignment(scope, "p", CONTRIBUTOR_ROLE)).rejects.toMatchObject({ status: 403, code: "AuthorizationFailed" });
  });

  test("federated credentials trust GitHub's OIDC issuer for exactly the given subject", async () => {
    const { arm: a, reqs } = arm([json(201, {})]);
    await a.ensureFederatedCredential("s", "rg", "id-1", "fc-1", "repo:alice/shop:environment:preview");
    expect(reqs[0]).toMatchObject({
      method: "PUT",
      url: "https://management.azure.com/subscriptions/s/resourceGroups/rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-1/federatedIdentityCredentials/fc-1?api-version=2024-11-30",
      body: { properties: { issuer: "https://token.actions.githubusercontent.com", subject: "repo:alice/shop:environment:preview", audiences: ["api://AzureADTokenExchange"] } },
    });
  });

  test("permission checks: the group form is parsed; a 404 at subscription scope means 'cannot tell', never 'allowed'", async () => {
    const owner = arm([json(200, { value: [{ actions: ["*"], notActions: [] }] })]);
    expect(await owner.arm.canAssignRoles("s", "rg")).toBe(true);
    expect(owner.reqs[0]!.url).toBe("https://management.azure.com/subscriptions/s/resourcegroups/rg/providers/Microsoft.Authorization/permissions?api-version=2022-04-01");
    expect(await arm([json(200, { value: [{ actions: ["*"], notActions: ["Microsoft.Authorization/*/Write"] }] })]).arm.canAssignRoles("s", "rg")).toBe(false);
    expect(await arm([json(404, { error: { code: "NotFound" } })]).arm.canAssignRoles("s")).toBeUndefined();
  });

  test("finds the web app's address", async () => {
    const { arm: a } = arm([json(200, { properties: { configuration: { ingress: { fqdn: "web.x.azurecontainerapps.io" } } } }), json(404, {})]);
    expect(await a.containerAppUrl("s", "rg", "web")).toBe("https://web.x.azurecontainerapps.io");
    expect(await a.containerAppUrl("s", "rg", "web")).toBeUndefined();
  });

  test("a throttled request is retried after the time Azure asks for", async () => {
    const sleeps: number[] = [];
    const { arm: a } = arm([json(429, {}, { "retry-after": "3" }), json(200, { value: [] })], sleeps);
    expect(await a.listSubscriptions()).toEqual([]);
    expect(sleeps).toEqual([3000]);
  });

  test("errors carry Azure's code and message, and never the token", async () => {
    const { arm: a } = arm([json(400, { error: { code: "InvalidLocation", message: "The location 'mars' is not available" } })]);
    const err = await a.ensureResourceGroup("s", "rg", "mars", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArmError);
    expect((err as ArmError).message).toBe("Azure: The location 'mars' is not available (InvalidLocation)");
    expect((err as Error).message).not.toContain("tok-abc");
  });
});

describe("deleting a resource group", () => {
  test("waits for the asynchronous delete to finish", async () => {
    const sleeps: number[] = [];
    const { arm: a, reqs } = arm(
      [
        new Response(null, { status: 202, headers: { "azure-asyncoperation": "https://management.azure.com/op/1", "retry-after": "5" } }),
        json(200, { status: "InProgress" }),
        json(200, { status: "Succeeded" }),
      ],
      sleeps,
    );
    await a.deleteResourceGroup("s", "rg");
    expect(reqs[0]).toMatchObject({ method: "DELETE", url: "https://management.azure.com/subscriptions/s/resourcegroups/rg?api-version=2021-04-01" });
    expect(reqs.slice(1).map((r) => r.url)).toEqual(["https://management.azure.com/op/1", "https://management.azure.com/op/1"]);
    expect(sleeps).toEqual([5000, 5000]);
  });

  test("falls back to the Location header, which answers 202 while running and 200 when done", async () => {
    const { arm: a } = arm([
      new Response(null, { status: 202, headers: { location: "https://management.azure.com/op/2", "retry-after": "1" } }),
      new Response(null, { status: 202 }),
      new Response(null, { status: 200 }),
    ]);
    await a.deleteResourceGroup("s", "rg");
  });

  test("a group that is already gone is fine; a failed delete is an error", async () => {
    await arm([json(404, {})]).arm.deleteResourceGroup("s", "rg");
    const { arm: a } = arm([new Response(null, { status: 202, headers: { "azure-asyncoperation": "https://management.azure.com/op/3", "retry-after": "1" } }), json(200, { status: "Failed" })]);
    await expect(a.deleteResourceGroup("s", "rg")).rejects.toMatchObject({ code: "Failed" });
  });

  test("gives up with a clear message instead of waiting forever", async () => {
    const a = new HttpArm({
      token: async () => "t",
      maxWaitMs: -1,
      sleep: async () => {},
      fetch: (async (_u: string, init?: RequestInit) =>
        (init?.method ?? "GET") === "DELETE"
          ? new Response(null, { status: 202, headers: { "azure-asyncoperation": "https://management.azure.com/op/4", "retry-after": "1" } })
          : new Response(JSON.stringify({ status: "InProgress" }), { status: 200 })) as typeof fetch,
    });
    await expect(a.deleteResourceGroup("s", "rg")).rejects.toMatchObject({ code: "Timeout" });
  });

  test("existence check", async () => {
    expect(await arm([json(200, { id: "x" })]).arm.resourceGroupExists("s", "rg")).toBe(true);
    expect(await arm([json(404, {})]).arm.resourceGroupExists("s", "rg")).toBe(false);
  });
});
