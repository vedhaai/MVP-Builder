import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ActionLog,
  DRAFT_DIR,
  actionKey,
  detectExtras,
  detectProduction,
  detectTech,
  fullProfile,
  profileMarkdown,
  resolveProduction,
  extrasConflicts,
  resolveExtras,
  resolveTech,
  stackLabel,
  openspecDirFor,
  parseExistingRepos,
  parseSpec,
  repoNames,
  repoRoles,
  type DetectedTech,
  type Engine,
  type OwnerFact,
  type RepoRole,
  type SetupAnswers,
  type SetupFacts,
} from "@mvpb/core";
import {
  assertCredentialFreeRemote,
  redact,
  runGit,
  type Provider,
  type ProtectResult,
  type Repo,
  type TokenStore,
} from "@mvpb/providers-core";
import { authEnvForRemote, type GitRunner } from "./push.js";
import { scaffoldRepos, type CiMode } from "./scaffold.js";
import { importExisting } from "./adopt.js";

export const SETUP_KEYS = ["platform", "name", "owner", "repoMode", "layout", "existingRepos", "frontend", "backend", "database", "orm", "ui", "styling", "state", "auth", "scale", "tenancy", "compliance", "cloud", "board"] as const;

export function answersFrom(setup: Record<string, unknown>): SetupAnswers {
  const out: SetupAnswers = {};
  for (const k of SETUP_KEYS) if (typeof setup[k] === "string") out[k] = setup[k] as string;
  return out;
}

/** The technology the user's own words name (see detectTech). Named technology is used without asking. */
export function detectedTechFrom(root: string, base: string): DetectedTech {
  const p = join(root, base, "requirement.md");
  return existsSync(p) ? detectTech(readFileSync(p, "utf8")) : {};
}

/** Extra libraries the requirement names (an ORM, a UI library, ...); used without asking. */
export function detectedExtrasFrom(root: string, base: string): string[] {
  const p = join(root, base, "requirement.md");
  return existsSync(p) ? detectExtras(readFileSync(p, "utf8")) : [];
}

/** Production answers the requirement names (cloud, compliance, multi-tenant, scale); used without asking. */
export function detectedProdFrom(root: string, base: string): ReturnType<typeof detectProduction> {
  const p = join(root, base, "requirement.md");
  return existsSync(p) ? detectProduction(readFileSync(p, "utf8")) : {};
}

export function productNameFrom(root: string, base: string): string {
  const p = join(root, base, "product-spec.json");
  if (!existsSync(p)) return "my-mvp";
  return parseSpec(readFileSync(p, "utf8")).spec?.name ?? "my-mvp";
}

/** Permission pre-checks: the CLI only offers what will work. */
export async function gatherFacts(
  root: string,
  base: string,
  store: TokenStore,
  providerFor: (token: string) => Provider,
): Promise<{ facts: SetupFacts; provider?: Provider }> {
  const productName = productNameFrom(root, base);
  const detected = detectedTechFrom(root, base);
  const detectedExtras = detectedExtrasFrom(root, base);
  const detectedProd = detectedProdFrom(root, base);
  const token = await store.get("github");
  if (!token) return { facts: { productName, detected, detectedExtras, detectedProd, signedIn: false, owners: [] } };
  const provider = providerFor(token);
  const owners: OwnerFact[] = [];
  for (const o of await provider.listOwners()) {
    const [repo, board] = await Promise.all([provider.canCreateRepo(o.login), provider.canCreateBoard(o.login)]);
    owners.push({ login: o.login, type: o.type, canCreateRepo: repo.ok, canCreateBoard: board.ok });
  }
  return { facts: { productName, detected, detectedExtras, detectedProd, signedIn: true, owners }, provider };
}

export interface ApplyResult {
  repos: Partial<Record<RepoRole, { owner: string; name: string; url: string; dir: string }>>;
  board?: { id: string; url: string };
  openspecDir: string;
  protection: Partial<Record<RepoRole, ProtectResult>>;
  /** Extras that do not fit the chosen technology; the build goes on and the agent is told. */
  warnings: string[];
  /** Files of the user's existing code copied into the repos (absent for a new project). */
  imported?: number;
}

/** Create or verify repos, clone each into its own subfolder, create the board, move drafts. */
export async function applySetup(opts: {
  root: string;
  engine: Engine;
  provider: Provider;
  store: TokenStore;
  /** What the requirement names (see detectedTechFrom); answers the user gave win over it. */
  detected?: DetectedTech;
  detectedExtras?: string[];
  detectedProd?: ReturnType<typeof detectProduction>;
  git?: GitRunner;
}): Promise<ApplyResult> {
  const { root, engine, provider, store } = opts;
  const git = opts.git ?? runGit;
  const state = engine.state;
  const a = answersFrom(state.setup);
  for (const k of ["owner", "name", "layout", "repoMode", "board"] as const) {
    if (!a[k]) throw new Error(`Setup is incomplete: missing ${k}. Run mvpb setup next.`);
  }
  const tech = resolveTech(a, { detected: opts.detected ?? {} });
  for (const k of ["frontend", "backend", "database"] as const) {
    if (!tech[k]) throw new Error(`Setup is incomplete: missing ${k}. Run mvpb setup next.`);
  }
  const profile = fullProfile(resolveProduction(a, opts.detectedProd));
  const extras = resolveExtras(a, { detectedExtras: opts.detectedExtras ?? [] });
  const warnings = extrasConflicts(tech, extras);
  const { owner, name, layout, repoMode } = a as Required<Pick<SetupAnswers, "owner" | "name" | "layout" | "repoMode">>;
  const log = new ActionLog(root);
  const roles = repoRoles(layout);
  const names =
    repoMode === "use-existing"
      ? (parseExistingRepos(a.existingRepos ?? "", layout).repos ?? {})
      : repoNames(name, layout);

  const result: ApplyResult = { repos: {}, openspecDir: openspecDirFor(name, layout), protection: {}, warnings };
  const repoObjs: Partial<Record<RepoRole, Repo>> = {};

  for (const role of roles) {
    const repoName = names[role];
    if (!repoName) throw new Error(`No repo name for ${role}`);
    // idempotent: re-running after a crash never creates a second repo
    await log.once(actionKey(state.buildId, "setup", `repo-${role}`), async () => {
      const existing = await provider.getRepo(owner, repoName);
      if (repoMode === "use-existing") {
        if (!existing) throw new Error(`${owner}/${repoName} does not exist`);
        if (!existing.empty) throw new Error(`${owner}/${repoName} is not empty; setup only uses empty repos`);
        return `${owner}/${repoName}`;
      }
      if (existing) throw new Error(`${owner}/${repoName} already exists. Pick another name or choose "use existing".`);
      const created = await provider.createRepo(owner, repoName, { private: true });
      return `${created.owner}/${created.name}`;
    });
    const repo = await provider.getRepo(owner, repoName);
    if (!repo) throw new Error(`${owner}/${repoName} disappeared after creation`);
    repoObjs[role] = repo;

    const dir = join(root, repoName);
    if (!existsSync(dir)) {
      assertCredentialFreeRemote(repo.cloneUrl);
      const { env, token } = await authEnvForRemote(repo.cloneUrl, store);
      const res = await git(["clone", repo.cloneUrl, dir], { cwd: root, env });
      if (res.code !== 0) {
        throw new Error(`git clone failed: ${redact(res.stderr, token ? [token] : []).trim()}`);
      }
    }
    const remote = await git(["remote", "get-url", "origin"], { cwd: dir });
    assertCredentialFreeRemote(remote.stdout.trim());
    result.repos[role] = { owner, name: repoName, url: repo.url, dir: repoName };
  }

  if (a.board === "yes") {
    const primary = repoObjs[layout === "separate" ? "spec" : "main"]!;
    const boardJson = await log.once(actionKey(state.buildId, "setup", "board"), async () => {
      const b = await provider.createBoard(owner, a.name ?? name, { linkRepo: { owner: primary.owner, name: primary.name } });
      return JSON.stringify({ id: b.id, url: b.url });
    });
    result.board = JSON.parse(boardJson) as { id: string; url: string };
  }

  // Move the drafts into openspec/ in the right repo; setup answers point later steps there.
  const target = join(root, result.openspecDir);
  const draft = join(root, DRAFT_DIR);
  if (existsSync(draft)) {
    mkdirSync(target, { recursive: true });
    cpSync(draft, target, { recursive: true });
  }
  // the agents read this: the scale, tenancy, compliance and cloud answers and what they make mandatory
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "production-profile.md"), profileMarkdown(profile, { staticSite: tech.backend === "none" }));
  const productTitle = productNameFrom(root, DRAFT_DIR) === "my-mvp" ? name : productNameFrom(root, DRAFT_DIR);
  // The user's existing code goes into the repos before the first commit, so the first commit carries it.
  const adopt = Array.isArray(state.setup["adopt"]) ? (state.setup["adopt"] as unknown[]).filter((x): x is string => typeof x === "string") : [];
  if (adopt.length) {
    result.imported = importExisting({
      root,
      adopt,
      roles,
      repoDirs: Object.fromEntries(Object.entries(result.repos).map(([role, r]) => [role, r.dir])) as Partial<Record<RepoRole, string>>,
    });
  }
  // Scaffold the template into each repo, push main, protect it. Drafts are already in openspec/.
  const ciMode: CiMode = state.setup["ciMode"] === "mvpb-checks" ? "mvpb-checks" : "actions";
  result.protection = await scaffoldRepos({
    root,
    buildId: state.buildId,
    provider,
    store,
    git,
    tech: { ...(tech as { frontend: string; backend: string; database: string }), extras },
    layout: layout as "monorepo" | "separate",
    name,
    title: productTitle,
    owner,
    ciMode,
    repos: Object.fromEntries(Object.entries(result.repos).map(([role, r]) => [role, { name: r.name, dir: r.dir }])),
  });

  engine.updateSetup({
    platform: a.platform,
    // the technology in effect (named in the requirement or answered), kept for every later step
    frontend: tech.frontend,
    backend: tech.backend,
    database: tech.database,
    extras: extras.join(","),
    scale: profile.scale,
    tenancy: profile.tenancy,
    compliance: profile.compliance,
    cloud: profile.cloud,
    stack: stackLabel(tech),
    ciMode,
    protection: result.protection,
    repos: result.repos,
    ...(result.board ? { boardInfo: result.board } : {}),
    openspecDir: result.openspecDir,
  });
  if (existsSync(draft)) rmSync(draft, { recursive: true, force: true });
  return result;
}
