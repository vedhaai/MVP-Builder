import { createHash } from "node:crypto";
import { roleAssignmentName, type Arm, type Identity, type Subscription } from "../src/azure.js";

/** An in-memory Azure that records what was created, so tests can check scope and cleanup. */
export class FakeArm implements Arm {
  subs: Subscription[] = [{ id: "sub-1111", name: "Dev subscription", tenantId: "tenant-2222" }];
  /** Subscription-scope check: true, false, or undefined when the API cannot say. */
  canAssign: boolean | undefined = true;
  canAssignInGroup = true;
  /** The URL the deployed web app answers on. */
  webUrl: string | undefined = "https://web.happy-tree-123.westeurope.azurecontainerapps.io";
  readonly groups = new Map<string, { location: string; tags: Record<string, string> }>();
  readonly identities = new Map<string, Identity>();
  readonly roles: { scope: string; principalId: string; role: string; name: string }[] = [];
  readonly creds: { identity: string; name: string; subject: string }[] = [];
  readonly calls: string[] = [];

  async listSubscriptions() {
    this.calls.push("listSubscriptions");
    return this.subs;
  }

  async canAssignRoles(sub: string, rg?: string) {
    this.calls.push(`canAssignRoles ${sub}${rg ? `/${rg}` : ""}`);
    return rg ? this.canAssignInGroup : this.canAssign;
  }

  async ensureResourceGroup(sub: string, name: string, location: string, tags: Record<string, string>) {
    this.calls.push(`ensureResourceGroup ${name}`);
    const created = !this.groups.has(`${sub}/${name}`);
    this.groups.set(`${sub}/${name}`, { location, tags });
    return { id: `/subscriptions/${sub}/resourceGroups/${name}`, created };
  }

  async ensureIdentity(sub: string, rg: string, name: string): Promise<Identity> {
    this.calls.push(`ensureIdentity ${name}`);
    const key = `${sub}/${rg}/${name}`;
    const h = createHash("sha1").update(key).digest("hex");
    const id: Identity = {
      id: `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/${name}`,
      clientId: `client-${h.slice(0, 8)}`,
      principalId: `principal-${h.slice(8, 16)}`,
      tenantId: "tenant-2222",
    };
    this.identities.set(key, id);
    return id;
  }

  async ensureRoleAssignment(scope: string, principalId: string, role: string) {
    this.calls.push(`ensureRoleAssignment ${scope}`);
    const name = roleAssignmentName(scope, principalId, role);
    if (!this.roles.some((r) => r.name === name)) this.roles.push({ scope, principalId, role, name });
    return `${scope}/providers/Microsoft.Authorization/roleAssignments/${name}`;
  }

  async ensureFederatedCredential(_sub: string, _rg: string, identity: string, name: string, subject: string) {
    this.calls.push(`ensureFederatedCredential ${name}`);
    const i = this.creds.findIndex((c) => c.identity === identity && c.name === name);
    if (i >= 0) this.creds[i] = { identity, name, subject };
    else this.creds.push({ identity, name, subject });
  }

  async containerAppUrl() {
    this.calls.push("containerAppUrl");
    return this.webUrl;
  }

  async resourceGroupExists(sub: string, name: string) {
    return this.groups.has(`${sub}/${name}`);
  }

  async deleteResourceGroup(sub: string, name: string) {
    this.calls.push(`deleteResourceGroup ${name}`);
    this.groups.delete(`${sub}/${name}`);
    // everything inside the group goes with it
    for (const k of [...this.identities.keys()]) if (k.startsWith(`${sub}/${name}/`)) this.identities.delete(k);
    for (let i = this.roles.length - 1; i >= 0; i--) if (this.roles[i]!.scope.endsWith(`/resourceGroups/${name}`)) this.roles.splice(i, 1);
    this.creds.length = 0;
  }
}
