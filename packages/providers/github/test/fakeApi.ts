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

export interface FakeCheckRun {
  id?: number;
  name: string;
  status: string;
  conclusion: string | null;
  output?: { title?: string; summary?: string };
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
  readonly protections: { kind: string; repo: string; checks: string[]; id?: number }[] = [];
  private statuses = new Map<string, { context: string; state: string }[]>();
  // (pull requests, branches and check runs are declared further down)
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

  private issues = new Map<string, { number: number; id: number; node_id: string; title: string; body: string; state: string; state_reason: string | null; labels: { name: string }[] }[]>();
  readonly issueComments = new Map<string, string[]>();
  readonly subIssueLinks: { parent: number; childId: number }[] = [];
  readonly projectItems: { id: string; issue: string; project: string; status: string | undefined }[] = [];
  /** A default GitHub Project has no "In Review" column. */
  statusOptions = ["Todo", "In Progress", "Done"];
  /** false simulates an account where the sub-issues API is not available. */
  subIssues = true;

  private issueJson(owner: string, name: string, i: { number: number; id: number; node_id: string; title: string; body: string; state: string; state_reason: string | null; labels: { name: string }[] }) {
    return { ...i, html_url: `https://github.com/${owner}/${name}/issues/${i.number}` };
  }

  readonly variables = new Map<string, Map<string, string>>();
  readonly environments = new Set<string>();
  readonly dispatches: { repo: string; workflow: string; ref: string }[] = [];
  workflowRuns: { id: number; status: string; conclusion: string | null; html_url: string }[] = [];

  private branches = new Map<string, string>();
  private prs = new Map<string, { number: number; state: string; merged: boolean; head: { ref: string; sha: string }; base: { ref: string } }[]>();
  private checkRuns = new Map<string, FakeCheckRun[]>();
  /** Test hook: plain-text Actions job logs by job (check run) id; a missing id answers 404. */
  readonly jobLogs = new Map<number, string>();

  /** Test hook: a branch now exists on the remote; returns its head commit. */
  pushBranch(owner: string, name: string, branch: string): string {
    const sha = `sha${this.branches.size + 1}${branch.replace(/\W/g, "")}`;
    this.branches.set(`${owner}/${name}#${branch}`, sha);
    return sha;
  }

  /** Test hook: what GitHub Actions reports for a commit. */
  addCheckRun(owner: string, name: string, sha: string, run: FakeCheckRun) {
    const k = `${owner}/${name}@${sha}`;
    this.checkRuns.set(k, [run, ...(this.checkRuns.get(k) ?? [])]);
  }

  private prJson(owner: string, name: string, p: { number: number; state: string; merged: boolean; head: { ref: string; sha: string }; base: { ref: string } }) {
    return { number: p.number, html_url: `https://github.com/${owner}/${name}/pull/${p.number}`, state: p.state, merged: p.merged, head: p.head, base: p.base };
  }

  private requiredChecksFor(repo: string): string[] {
    return this.protections.filter((p) => p.repo === repo).flatMap((p) => p.checks);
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
    const res = this.route(method, url.pathname, url.searchParams, body);
    // a hand-built Response has no url; octokit's paginate reads it for list endpoints that wrap arrays
    Object.defineProperty(res, "url", { value: url.href });
    return res;
  };

  private repoJson(r: Repo) {
    return {
      name: r.name,
      id: 5000 + r.name.length,
      owner: { login: r.owner, id: 7000 + r.owner.length },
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
      const id = this.protections.length + 1;
      this.protections.push({ kind: "ruleset", repo: `${m[1]}/${m[2]}`, checks, id });
      return json(201, { id });
    }
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/rulesets$/))) {
      const key = `${m[1]}/${m[2]}`;
      return json(200, this.protections.filter((p) => p.repo === key && p.kind === "ruleset").map((p) => ({ id: p.id, name: "mvpb: protect main" })));
    }
    if (method === "PUT" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/rulesets\/(\d+)$/))) {
      const p = this.protections.find((x) => x.kind === "ruleset" && x.id === Number(m![3]));
      if (!p) return json(404, { message: "Not Found" });
      p.checks = (body["rules"] as any[]).flatMap((x) => x.parameters?.required_status_checks ?? []).map((c) => c.context);
      return json(200, { id: p.id });
    }
    if (method === "PATCH" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/branches\/main\/protection\/required_status_checks$/))) {
      const p = this.protections.find((x) => x.kind === "branch-protection" && x.repo === `${m![1]}/${m![2]}`);
      if (!p) return json(404, { message: "Branch not protected" });
      p.checks = ((body["checks"] ?? []) as { context: string }[]).map((c) => c.context);
      return json(200, {});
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
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/commits\/([^/]+)\/check-runs$/))) {
      const runs = this.checkRuns.get(`${m[1]}/${m[2]}@${m[3]}`) ?? [];
      return json(200, { total_count: runs.length, check_runs: runs });
    }
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/actions\/jobs\/(\d+)\/logs$/))) {
      const log = this.jobLogs.get(Number(m[3]));
      if (log === undefined) return json(404, { message: "Not Found" });
      return new Response(log, { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (method === "POST" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls$/))) {
      const key = `${m[1]}/${m[2]}`;
      if (!this.repos.has(key)) return json(404, { message: "Not Found" });
      const sha = this.branches.get(`${key}#${body["head"]}`);
      if (!sha) return json(422, { message: "Validation Failed", errors: [{ message: `head branch ${body["head"]} does not exist` }] });
      const list = this.prs.get(key) ?? [];
      if (list.some((p) => p.state === "open" && p.head.ref === body["head"])) {
        return json(422, { message: "Validation Failed", errors: [{ message: "A pull request already exists" }] });
      }
      const pr = { number: list.length + 1, state: "open", merged: false, head: { ref: body["head"], sha }, base: { ref: body["base"] } };
      this.prs.set(key, [...list, pr]);
      return json(201, this.prJson(m[1]!, m[2]!, pr));
    }
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls$/))) {
      const key = `${m[1]}/${m[2]}`;
      if (!this.repos.has(key)) return json(404, { message: "Not Found" });
      const head = (q.get("head") ?? "").split(":")[1];
      const found = (this.prs.get(key) ?? []).filter((p) => p.state === (q.get("state") ?? "open") && (!head || p.head.ref === head));
      return json(200, found.map((p) => this.prJson(m![1]!, m![2]!, p)));
    }
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/))) {
      const p = (this.prs.get(`${m[1]}/${m[2]}`) ?? []).find((x) => x.number === Number(m![3]));
      return p ? json(200, this.prJson(m[1]!, m[2]!, p)) : json(404, { message: "Not Found" });
    }
    if (method === "PUT" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/merge$/))) {
      const key = `${m[1]}/${m[2]}`;
      const p = (this.prs.get(key) ?? []).find((x) => x.number === Number(m![3]));
      if (!p) return json(404, { message: "Not Found" });
      if (p.state !== "open") return json(405, { message: "Pull Request is not mergeable" });
      const statuses = this.statuses.get(`${key}@${p.head.sha}`) ?? [];
      const runs = this.checkRuns.get(`${key}@${p.head.sha}`) ?? [];
      for (const need of this.requiredChecksFor(key)) {
        const s = statuses.find((x) => x.context.toLowerCase() === need.toLowerCase());
        const r = runs.find((x) => x.name.toLowerCase() === need.toLowerCase());
        const ok = r ? r.status === "completed" && r.conclusion === "success" : s?.state === "success";
        if (!ok) return json(405, { message: `Required status check "${need}" is expected.` });
      }
      p.state = "closed";
      p.merged = true;
      return json(200, { merged: true });
    }
    if (method === "POST" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/issues$/))) {
      const key = `${m[1]}/${m[2]}`;
      if (!this.repos.has(key)) return json(404, { message: "Not Found" });
      const list = this.issues.get(key) ?? [];
      const issue = { number: list.length + 1, id: 9000 + list.length + 1, node_id: `I_${key}_${list.length + 1}`, title: body["title"], body: body["body"] ?? "", state: "open", state_reason: null as string | null, labels: ((body["labels"] ?? []) as string[]).map((name) => ({ name })) };
      this.issues.set(key, [...list, issue]);
      return json(201, this.issueJson(m[1]!, m[2]!, issue));
    }
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/issues$/))) {
      const key = `${m[1]}/${m[2]}`;
      if (!this.repos.has(key)) return json(404, { message: "Not Found" });
      const want = q.get("labels");
      const list = (this.issues.get(key) ?? []).filter((i) => !want || i.labels.some((l) => l.name === want));
      return json(200, list.map((i) => this.issueJson(m![1]!, m![2]!, i)));
    }
    if ((method === "GET" || method === "PATCH") && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)$/))) {
      const issue = (this.issues.get(`${m[1]}/${m[2]}`) ?? []).find((i) => i.number === Number(m![3]));
      if (!issue) return json(404, { message: "Not Found" });
      if (method === "PATCH") {
        if (body["title"] !== undefined) issue.title = body["title"];
        if (body["body"] !== undefined) issue.body = body["body"];
        if (body["labels"] !== undefined) issue.labels = (body["labels"] as string[]).map((name) => ({ name }));
        if (body["state"] !== undefined) {
          issue.state = body["state"];
          issue.state_reason = body["state_reason"] ?? null;
        }
      }
      return json(200, this.issueJson(m[1]!, m[2]!, issue));
    }
    if (method === "POST" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/comments$/))) {
      const k = `${m[1]}/${m[2]}#${m[3]}`;
      this.issueComments.set(k, [...(this.issueComments.get(k) ?? []), body["body"]]);
      return json(201, { id: 1 });
    }
    if (method === "POST" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/sub_issues$/))) {
      if (!this.subIssues) return json(404, { message: "Not Found" });
      this.subIssueLinks.push({ parent: Number(m[3]), childId: body["sub_issue_id"] });
      return json(201, {});
    }
    if (method === "POST" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/actions\/variables$/))) {
      const key = `${m[1]}/${m[2]}`;
      if (!this.repos.has(key)) return json(404, { message: "Not Found" });
      const vars = this.variables.get(key) ?? new Map<string, string>();
      if (vars.has(body["name"])) return json(409, { message: "Variable already exists" });
      vars.set(body["name"], body["value"]);
      this.variables.set(key, vars);
      return json(201, {});
    }
    if ((method === "PATCH" || method === "DELETE") && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/actions\/variables\/([^/]+)$/))) {
      const vars = this.variables.get(`${m[1]}/${m[2]}`);
      if (!vars?.has(m[3]!)) return json(404, { message: "Not Found" });
      if (method === "PATCH") vars.set(m[3]!, body["value"]);
      else vars.delete(m[3]!);
      return json(204, undefined);
    }
    if ((method === "PUT" || method === "DELETE") && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/environments\/([^/]+)$/))) {
      const k = `${m[1]}/${m[2]}/${decodeURIComponent(m[3]!)}`;
      if (method === "PUT") {
        this.environments.add(k);
        return json(200, { name: m[3] });
      }
      if (!this.environments.delete(k)) return json(404, { message: "Not Found" });
      return json(204, undefined);
    }
    if (method === "POST" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/actions\/workflows\/([^/]+)\/dispatches$/))) {
      this.dispatches.push({ repo: `${m[1]}/${m[2]}`, workflow: m[3]!, ref: body["ref"] });
      return json(204, undefined);
    }
    if (method === "GET" && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/actions\/workflows\/([^/]+)\/runs$/))) {
      return json(200, { total_count: this.workflowRuns.length, workflow_runs: this.workflowRuns.slice(0, 1) });
    }
    if (method === "POST" && path === "/graphql") {
      const query = String(body["query"]);
      const vars = (body["variables"] ?? {}) as Record<string, string>;
      if (query.includes("projectsV2(first")) {
        const key = `${vars["owner"]}/${vars["name"]}`;
        const rid = this.repos.get(key)?.nodeId;
        const nodes = this.projects.map((p, i) => ({ p, i })).filter(({ p }) => p.repositoryId && p.repositoryId === rid).map(({ p, i }) => ({ id: `PVT_${i + 1}`, url: `https://github.com/users/x/projects/${i + 1}`, title: p.title }));
        return json(200, { data: { repository: { projectsV2: { nodes } } } });
      }
      if (query.includes("projectItems")) {
        const nodes = this.projectItems.filter((p) => p.issue === vars["id"]).map((p) => ({ id: p.id, project: { id: p.project } }));
        return json(200, { data: { node: { projectItems: { nodes } } } });
      }
      if (query.includes("addProjectV2ItemById")) {
        const item = { id: `ITEM_${this.projectItems.length + 1}`, issue: vars["content"]!, project: vars["project"]!, status: undefined as string | undefined };
        this.projectItems.push(item);
        return json(200, { data: { addProjectV2ItemById: { item: { id: item.id } } } });
      }
      if (query.includes('field(name: "Status")')) {
        return json(200, { data: { node: { field: { id: "FIELD_STATUS", options: this.statusOptions.map((name) => ({ id: `OPT_${name}`, name })) } } } });
      }
      if (query.includes("updateProjectV2ItemFieldValue")) {
        const item = this.projectItems.find((p) => p.id === vars["item"]);
        if (item) item.status = String(vars["option"]).replace("OPT_", "");
        return json(200, { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: vars["item"] } } } });
      }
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
