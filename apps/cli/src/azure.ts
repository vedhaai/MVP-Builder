import { createHash } from "node:crypto";
import { PublicClientApplication } from "@azure/msal-node";

/**
 * Azure Resource Manager, only what the preview deploy needs. The interface is small so tests use
 * an in-memory fake; HttpArm is the real thing over fetch.
 *
 * API versions come from the Microsoft Learn REST reference (checked 2026-11-25): resource groups
 * 2021-04-01, subscriptions 2022-12-01, role assignments and permissions 2022-04-01, managed
 * identities and federated credentials 2024-11-30. NOT confirmed from the docs: the Container Apps
 * api-version (2023-05-01 is used) and the subscription-scope permissions endpoint (a 404 there is
 * treated as "cannot tell", never as "allowed").
 */

export interface Subscription {
  id: string;
  name: string;
  tenantId: string;
}

export interface Identity {
  id: string;
  clientId: string;
  principalId: string;
  tenantId: string;
}

export interface Arm {
  listSubscriptions(): Promise<Subscription[]>;
  /** Can the signed-in user create role assignments here? undefined: the API cannot say. */
  canAssignRoles(subscriptionId: string, resourceGroup?: string): Promise<boolean | undefined>;
  ensureResourceGroup(subscriptionId: string, name: string, location: string, tags: Record<string, string>): Promise<{ id: string; created: boolean }>;
  ensureIdentity(subscriptionId: string, resourceGroup: string, name: string, location: string): Promise<Identity>;
  /** Idempotent: the assignment name is derived from scope, principal and role. */
  ensureRoleAssignment(scope: string, principalId: string, roleDefinitionGuid: string): Promise<string>;
  ensureFederatedCredential(subscriptionId: string, resourceGroup: string, identity: string, name: string, subject: string): Promise<void>;
  containerAppUrl(subscriptionId: string, resourceGroup: string, app: string): Promise<string | undefined>;
  resourceGroupExists(subscriptionId: string, name: string): Promise<boolean>;
  /** Deletes the group and everything in it, and waits for the delete to finish. */
  deleteResourceGroup(subscriptionId: string, name: string): Promise<void>;
}

/** Built-in Contributor role (verified in the Azure built-in roles table). */
export const CONTRIBUTOR_ROLE = "b24988ac-6180-42a0-ab88-20f7382dd24c";
export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const OIDC_AUDIENCE = "api://AzureADTokenExchange";

export class ArmError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ArmError";
  }
}

/** An Azure action pattern such as Microsoft.Authorization/* against a concrete action. */
const matches = (pattern: string, action: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i").test(action);

/**
 * Effective permissions are the union of the entries' (actions minus notActions). Contributor has
 * actions "*" but notActions "Microsoft.Authorization/*\/write", so it must NOT count as allowed.
 */
export function permitsRoleAssignmentWrite(perms: { actions?: string[]; notActions?: string[] }[]): boolean {
  const action = "Microsoft.Authorization/roleAssignments/write";
  return perms.some(
    (p) => (p.actions ?? []).some((a) => matches(a, action)) && !(p.notActions ?? []).some((n) => matches(n, action)),
  );
}

/** A deterministic GUID, so creating the same role assignment twice is the same request. */
export function roleAssignmentName(scope: string, principalId: string, role: string): string {
  const h = createHash("sha1").update(`${scope}|${principalId}|${role}`.toLowerCase()).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface HttpArmOptions {
  token: () => Promise<string>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Give up on a long delete after this long. */
  maxWaitMs?: number;
}

const BASE = "https://management.azure.com";

export class HttpArm implements Arm {
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  constructor(private readonly o: HttpArmOptions) {
    this.f = o.fetch ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async call(method: string, url: string, body?: unknown): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const res = await this.f(url.startsWith("http") ? url : `${BASE}${url}`, {
        method,
        headers: { Authorization: `Bearer ${await this.o.token()}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if ((res.status === 429 || res.status === 503) && attempt < 4) {
        await this.sleep(Math.min(Number(res.headers.get("retry-after") ?? 2), 30) * 1000);
        continue;
      }
      return res;
    }
  }

  private async json<T>(res: Response): Promise<T> {
    if (res.ok) return (res.status === 204 ? {} : await res.json()) as T;
    let code = String(res.status);
    let message = res.statusText;
    try {
      const j = (await res.json()) as { error?: { code?: string; message?: string } };
      code = j.error?.code ?? code;
      message = j.error?.message ?? message;
    } catch {
      // not JSON
    }
    throw new ArmError(res.status, code, `Azure: ${message} (${code})`);
  }

  async listSubscriptions(): Promise<Subscription[]> {
    const out: Subscription[] = [];
    let url: string | undefined = "/subscriptions?api-version=2022-12-01";
    while (url) {
      const j: { value: { subscriptionId: string; displayName: string; tenantId: string; state: string }[]; nextLink?: string } = await this.json(await this.call("GET", url));
      out.push(...j.value.filter((s) => s.state === "Enabled").map((s) => ({ id: s.subscriptionId, name: s.displayName, tenantId: s.tenantId })));
      url = j.nextLink;
    }
    return out;
  }

  async canAssignRoles(subscriptionId: string, resourceGroup?: string): Promise<boolean | undefined> {
    const scope = resourceGroup ? `/subscriptions/${subscriptionId}/resourcegroups/${resourceGroup}` : `/subscriptions/${subscriptionId}`;
    const res = await this.call("GET", `${scope}/providers/Microsoft.Authorization/permissions?api-version=2022-04-01`);
    if (res.status === 404) return undefined; // the subscription-scope form is not documented: cannot tell
    const j = await this.json<{ value: { actions?: string[]; notActions?: string[] }[] }>(res);
    return permitsRoleAssignmentWrite(j.value);
  }

  async ensureResourceGroup(sub: string, name: string, location: string, tags: Record<string, string>) {
    const path = `/subscriptions/${sub}/resourcegroups/${name}?api-version=2021-04-01`;
    const res = await this.call("PUT", path, { location, tags });
    const j = await this.json<{ id: string }>(res);
    return { id: j.id, created: res.status === 201 };
  }

  async ensureIdentity(sub: string, rg: string, name: string, location: string): Promise<Identity> {
    const path = `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/${name}?api-version=2024-11-30`;
    const j = await this.json<{ id: string; properties: { clientId: string; principalId: string; tenantId: string } }>(await this.call("PUT", path, { location }));
    return { id: j.id, ...j.properties };
  }

  async ensureRoleAssignment(scope: string, principalId: string, roleGuid: string): Promise<string> {
    const name = roleAssignmentName(scope, principalId, roleGuid);
    const sub = scope.split("/")[2];
    const res = await this.call("PUT", `${scope}/providers/Microsoft.Authorization/roleAssignments/${name}?api-version=2022-04-01`, {
      properties: {
        roleDefinitionId: `/subscriptions/${sub}/providers/Microsoft.Authorization/roleDefinitions/${roleGuid}`,
        principalId,
        // ServicePrincipal avoids "principal not found" while a new identity is still replicating
        principalType: "ServicePrincipal",
      },
    });
    if (res.status === 409) return `${scope}/providers/Microsoft.Authorization/roleAssignments/${name}`; // already assigned
    return (await this.json<{ id: string }>(res)).id;
  }

  async ensureFederatedCredential(sub: string, rg: string, identity: string, name: string, subject: string): Promise<void> {
    const path = `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/${identity}/federatedIdentityCredentials/${name}?api-version=2024-11-30`;
    await this.json(await this.call("PUT", path, { properties: { issuer: GITHUB_OIDC_ISSUER, subject, audiences: [OIDC_AUDIENCE] } }));
  }

  async containerAppUrl(sub: string, rg: string, app: string): Promise<string | undefined> {
    const res = await this.call("GET", `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.App/containerApps/${app}?api-version=2023-05-01`);
    if (res.status === 404) return undefined;
    const j = await this.json<{ properties?: { configuration?: { ingress?: { fqdn?: string } } } }>(res);
    const fqdn = j.properties?.configuration?.ingress?.fqdn;
    return fqdn ? `https://${fqdn}` : undefined;
  }

  async resourceGroupExists(sub: string, name: string): Promise<boolean> {
    const res = await this.call("GET", `/subscriptions/${sub}/resourcegroups/${name}?api-version=2021-04-01`);
    if (res.status === 404) return false;
    await this.json(res);
    return true;
  }

  async deleteResourceGroup(sub: string, name: string): Promise<void> {
    const res = await this.call("DELETE", `/subscriptions/${sub}/resourcegroups/${name}?api-version=2021-04-01`);
    if (res.status === 404) return;
    if (res.status !== 200 && res.status !== 202) await this.json(res);
    const url = res.headers.get("azure-asyncoperation") ?? res.headers.get("location");
    if (res.status !== 202 || !url) return;
    const deadline = Date.now() + (this.o.maxWaitMs ?? 30 * 60_000);
    for (;;) {
      const wait = Math.min(Number(res.headers.get("retry-after") ?? 10), 60);
      await this.sleep(wait * 1000);
      const poll = await this.call("GET", url);
      if (poll.status === 200 || poll.status === 204) {
        const body = (await poll.json().catch(() => ({}))) as { status?: string };
        if (!body.status || body.status === "Succeeded") return;
        if (body.status === "Failed" || body.status === "Canceled") throw new ArmError(500, body.status, `Azure: deleting ${name} ${body.status.toLowerCase()}`);
      } else if (poll.status !== 202) {
        await this.json(poll);
      }
      if (Date.now() > deadline) throw new ArmError(504, "Timeout", `Azure is still deleting ${name}; check the portal and run mvpb preview destroy again.`);
    }
  }
}

/** The user signs in with a device code. The token lives in memory for this command only. */
export interface AzureAuth {
  token(): Promise<string>;
}

export function msalAuth(clientId: string, show: (message: string) => void): AzureAuth {
  const app = new PublicClientApplication({ auth: { clientId, authority: "https://login.microsoftonline.com/organizations" } });
  let cached: { token: string; expires: number } | undefined;
  return {
    async token() {
      if (cached && cached.expires > Date.now() + 60_000) return cached.token;
      const r = await app.acquireTokenByDeviceCode({
        scopes: ["https://management.azure.com/.default"],
        deviceCodeCallback: (c) => show(c.message),
      });
      if (!r) throw new Error("Azure sign-in did not complete.");
      cached = { token: r.accessToken, expires: r.expiresOn?.getTime() ?? Date.now() + 50 * 60_000 };
      return r.accessToken;
    },
  };
}
