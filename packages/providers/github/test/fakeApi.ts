/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON bodies in a test fake */
/** A small in-memory imitation of the GitHub REST and GraphQL endpoints we use. */

interface Repo {
  owner: string;
  name: string;
  private: boolean;
  empty: boolean;
  nodeId: string;
}

export interface FakeApiOptions {
  user?: string;
  orgs?: { login: string; canCreateRepo: boolean; role?: string }[];
  /** Free plan: no rulesets or branch protection on private repos. */
  freePlan?: boolean;
  /** Respond 429 to the first request. */
  rateLimitOnce?: boolean;
  /** Respond 503 to the first N requests. */
  outages?: number;
  token?: string;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });

export class FakeGithubApi {
  readonly repos = new Map<string, Repo>();
  readonly requests: string[] = [];
  readonly projects: { ownerId: string; title: string; repositoryId: string | null }[] = [];
  readonly protections: { kind: string; repo: string; checks: string[] }[] = [];
  private statuses = new Map<string, { context: string; state: string }[]>();
  private limited = false;
  private outagesLeft: number;
  readonly user: string;
  readonly orgs: { login: string; canCreateRepo: boolean; role?: string }[];
  private readonly freePlan: boolean;
  private readonly rateLimitOnce: boolean;
  readonly token: string;

  constructor(o: FakeApiOptions = {}) {
    this.user = o.user ?? "alice";
    this.orgs = o.orgs ?? [
      { login: "acme", canCreateRepo: true, role: "admin" },
      { login: "locked", canCreateRepo: false, role: "member" },
    ];
    this.freePlan = o.freePlan ?? false;
    this.rateLimitOnce = o.rateLimitOnce ?? false;
    this.outagesLeft = o.outages ?? 0;
    this.token = o.token ?? "gho_" + "t".repeat(36);
  }

  markPushed(owner: string, name: string) {
    const r = this.repos.get(`${owner}/${name}`);
    if (r) r.empty = false;
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    this.requests.push(`${method} ${url.pathname}`);
    const headers = new Headers(init?.headers);
    if (!(headers.get("authorization") ?? "").includes(this.token)) {
      return json(401, { message: "Bad credentials" });
    }
    if (this.outagesLeft > 0) {
      this.outagesLeft--;
      return json(503, { message: "Service unavailable" });
    }
    if (this.rateLimitOnce && !this.limited) {
      this.limited = true;
      return json(429, { message: "rate limit" }, { "retry-after": "1" });
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : {};
    return this.route(method, url.pathname, url.searchParams, body);
  };

  private repoJson(r: Repo) {
    return {
      name: r.name,
      owner: { login: r.owner },
      private: r.private,
      html_url: `https://github.com/${r.owner}/${r.name}`,
      clone_url: `https://github.com/${r.owner}/${r.name}.git`,
      default_branch: "main",
      node_id: r.nodeId,
    };
  }

  private create(owner: string, body: Record<string, any>): Response {
    const key = `${owner}/${body["name"]}`;
    if (this.repos.has(key)) {
      return json(422, { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] });
    }
    const r: Repo = { owner, name: body["name"], private: body["private"] ?? false, empty: true, nodeId: `R_${this.repos.size + 1}` };
    this.repos.set(key, r);
    return json(201, this.repoJson(r));
  }

  private route(method: string, path: string, q: URLSearchParams, body: Record<string, any>): Response {
    let m: RegExpMatchArray | null;
    if (method === "GET" && path === "/user") return json(200, { login: this.user, id: 1, node_id: "U_1", type: "User" });
    if (method === "GET" && path === "/user/orgs") return json(200, this.orgs.map((o) => ({ login: o.login })));
    if (method === "GET" && (m = path.match(/^\/user\/memberships\/orgs\/([^/]+)$/))) {
      const o = this.orgs.find((x) => x.login === m![1]);
      return o
        ? json(200, { state: "active", role: o.role ?? "member", permissions: { can_create_repository: o.canCreateRepo } })
        : json(404, { message: "Not Found" });
    }
    if (method === "POST" && path === "/user/repos") return this.create(this.user, body);
    if (method === "POST" && (m = path.match(/^\/orgs\/([^/]+)\/repos$/))) {
      const o = this.orgs.find((x) => x.login === m![1]);
      if (!o) return json(404, { message: "Not Found" });
      if (!o.canCreateRepo) return json(403, { message: "You are not allowed to create repositories in this organization" });
      return this.create(o.login, body);
    }
    if (method === "GET" && (m = path.match(/^\/users\/([^/]+)$/))) {
      const known = m[1] === this.user || this.orgs.some((o) => o.login === m![1]);
      return known ? json(200, { login: m[1], node_id: `OWNER_${m[1]}` }) : json(404, { message: "Not Found" });
    }
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)$/))) {
      const r = this.repos.get(`${m[1]}/${m[2]}`);
      return r ? json(200, this.repoJson(r)) : json(404, { message: "Not Found" });
    }
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/commits$/))) {
      const r = this.repos.get(`${m[1]}/${m[2]}`);
      if (!r) return json(404, { message: "Not Found" });
      if (r.empty) return json(409, { message: "Git Repository is empty." });
      return json(200, [{ sha: "c0ffee" }]);
    }
    if (method === "POST" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/rulesets$/))) {
      const r = this.repos.get(`${m[1]}/${m[2]}`);
      if (!r) return json(404, { message: "Not Found" });
      if (this.freePlan && r.private) return json(403, { message: "Upgrade to GitHub Pro or make this repository public to enable this feature." });
      const checks = (body["rules"] as any[]).flatMap((x) => x.parameters?.required_status_checks ?? []).map((c) => c.context);
      this.protections.push({ kind: "ruleset", repo: `${m[1]}/${m[2]}`, checks });
      return json(201, { id: 1 });
    }
    if (method === "PUT" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/branches\/main\/protection$/))) {
      const r = this.repos.get(`${m[1]}/${m[2]}`);
      if (!r) return json(404, { message: "Not Found" });
      if (this.freePlan && r.private) return json(403, { message: "Upgrade to GitHub Pro or make this repository public to enable this feature." });
      const checks = (body["required_status_checks"]?.checks ?? []).map((c: any) => c.context);
      this.protections.push({ kind: "branch-protection", repo: `${m[1]}/${m[2]}`, checks });
      return json(200, {});
    }
    if (method === "POST" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/statuses\/([^/]+)$/))) {
      if (!this.repos.has(`${m[1]}/${m[2]}`)) return json(404, { message: "Not Found" });
      const k = `${m[1]}/${m[2]}@${m[3]}`;
      this.statuses.set(k, [{ context: body["context"], state: body["state"] }, ...(this.statuses.get(k) ?? [])]);
      return json(201, { id: 1 });
    }
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/commits\/([^/]+)\/statuses$/))) {
      const list = this.statuses.get(`${m[1]}/${m[2]}@${m[3]}`) ?? [];
      void q;
      return json(200, list.map((s, i) => ({ id: i, context: s.context, state: s.state })));
    }
    if (method === "POST" && path === "/graphql") {
      const v = body["variables"] as { ownerId: string; title: string; repositoryId: string | null };
      if (!String(body["query"]).includes("createProjectV2")) return json(200, { errors: [{ message: "unsupported query" }] });
      this.projects.push(v);
      const n = this.projects.length;
      return json(200, { data: { createProjectV2: { projectV2: { id: `PVT_${n}`, url: `https://github.com/users/x/projects/${n}`, title: v.title } } } });
    }
    return json(404, { message: `Not Found (fake): ${method} ${path}` });
  }
}
