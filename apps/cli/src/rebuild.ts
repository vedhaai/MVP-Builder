import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  STEPS,
  approvalFiles,
  newState,
  openspecDirFor,
  parseSpec,
  MAX_ATTEMPTS,
  saveState,
  type State,
  type StepName,
  type Story,
} from "@mvpb/core";
import type { Provider, WorkItem } from "@mvpb/providers-core";
import { listFilesUnder } from "./files.js";
import { makeHasher } from "./hash.js";
import type { GitRunner } from "./push.js";
import { branchFor } from "./story.js";

export interface RebuildResult {
  state: State;
  notes: string[];
}

/** https://<host>/<owner>/<repo>(.git): any host, so GitHub Enterprise works too. No credentials allowed. */
function parseRemote(url: string): { owner: string; name: string } | undefined {
  const m = url.trim().match(/^https:\/\/[^/@]+\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  return m ? { owner: m[1]!, name: m[2]! } : undefined;
}

const META_RE = /<!-- mvpb-meta (\{.*\}) -->/;

interface Meta {
  wave?: number;
  points?: number;
  dependsOn?: string[];
  repos?: string[];
  requirements?: string[];
  splitFrom?: string;
}

function parseMeta(body: string): Meta {
  const m = body.match(META_RE);
  if (!m) return {};
  try {
    return JSON.parse(m[1]!) as Meta;
  } catch {
    return {};
  }
}

function acceptanceFrom(body: string): string[] {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith("Tasks (acceptance criteria):"));
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    const m = l.match(/^- \[[ xX]\] (.*)$/);
    if (!m) break;
    out.push(m[1]!);
  }
  return out;
}

function storyFrom(item: WorkItem, all: WorkItem[]): Story {
  const meta = parseMeta(item.body);
  const replacedBy = all
    .filter((o) => o.kind === "story" && parseMeta(o.body).splitFrom === item.cliId)
    .map((o) => o.cliId)
    .sort();
  let status: Story["status"] = "todo";
  if (item.closed) status = item.state === "done" ? "merged" : replacedBy.length > 0 ? "split" : "descoped";
  else if (item.blocked) status = "blocked";
  else if (item.state === "in_progress") status = "in_progress";
  else if (item.state === "in_review") status = "in_review";
  return {
    id: item.cliId,
    title: item.title.replace(/^S-\d+:\s*/, ""),
    acceptance: acceptanceFrom(item.body),
    dependsOn: meta.dependsOn ?? [],
    repos: meta.repos ?? [],
    points: meta.points ?? 1,
    wave: meta.wave ?? 0,
    requirements: meta.requirements ?? [],
    status,
    attempts: status === "blocked" ? MAX_ATTEMPTS : 0,
    externalId: String(item.number),
    externalUrl: item.url,
    replacedBy,
    repoState: {},
    ...(meta.splitFrom ? { splitFrom: meta.splitFrom } : {}),
    ...(status === "descoped" ? { note: "closed as not planned on the board (descoped or removed)" } : {}),
  };
}

/**
 * The board and git are the durable record. If .mvpb/ is lost, rebuild the state from: the repos'
 * remotes (who owns what, which layout), the committed openspec files (how far the planning got),
 * the board items (stories, with their CLI IDs and metadata), and the branches and PRs of any
 * story in flight. Things that cannot be recovered are listed in the notes, not guessed silently.
 */
export async function rebuildWorkspace(d: {
  root: string;
  provider: Provider;
  git: GitRunner;
}): Promise<RebuildResult> {
  const notes: string[] = [];
  const out = async (cwd: string, args: string[]) => {
    const r = await d.git(args, { cwd });
    return r.code === 0 ? r.stdout.trim() : "";
  };

  // 1. which repos are here, and who owns them
  const found: { dir: string; owner: string; name: string }[] = [];
  for (const entry of readdirSync(d.root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const abs = join(d.root, entry.name);
    if (!existsSync(join(abs, ".git"))) continue;
    const ref = parseRemote(await out(abs, ["remote", "get-url", "origin"]));
    if (ref) found.push({ dir: entry.name, ...ref });
  }
  if (found.length === 0) {
    throw new Error("No repos with a remote were found in this folder, so there is nothing to rebuild from. Start again with /mvpb:start.");
  }
  const owner = found[0]!.owner;
  const spec = found.find((f) => f.name.endsWith("-spec"));
  const web = found.find((f) => f.name.endsWith("-web"));
  const api = found.find((f) => f.name.endsWith("-api"));
  const separate = !!(spec && web && api && spec.name.slice(0, -5) === web.name.slice(0, -4) && web.name.slice(0, -4) === api.name.slice(0, -4));
  if (!separate && found.length !== 1) {
    throw new Error(`Found ${found.length} repos (${found.map((f) => f.name).join(", ")}) that do not form one product. Rebuild needs one monorepo, or <name>-spec, <name>-web and <name>-api.`);
  }
  const layout = separate ? "separate" : "monorepo";
  const name = separate ? spec!.name.slice(0, -5) : found[0]!.name;
  const repos: Record<string, { dir: string; owner: string; name: string }> = separate
    ? { spec: spec!, web: web!, api: api! }
    : { main: found[0]! };
  const repoMap = Object.fromEntries(
    Object.entries(repos).map(([role, r]) => [role, { owner: r.owner, name: r.name, url: `https://github.com/${r.owner}/${r.name}`, dir: r.dir }]),
  );
  const openspecDir = openspecDirFor(name, layout);
  const primary = separate ? spec! : found[0]!;
  const primaryRef = { owner: primary.owner, name: primary.name };

  // 2. how far planning got, from the files in the spec location
  const specPath = join(d.root, openspecDir, "product-spec.json");
  if (!existsSync(specPath)) throw new Error(`${openspecDir}/product-spec.json is missing, so the product cannot be identified.`);
  const productSpec = parseSpec(readFileSync(specPath, "utf8")).spec;
  if (!productSpec) throw new Error(`${openspecDir}/product-spec.json is invalid.`);
  const has = (rel: string) => existsSync(join(d.root, openspecDir, rel));
  const onMain = async (rel: string) => (await d.git(["show", `main:${openspecDir.slice(primary.dir.length + 1)}/${rel}`], { cwd: join(d.root, primary.dir) })).code === 0;

  // 3. the board
  const items = await d.provider.listWorkItems(primaryRef);
  const boardRef = await d.provider.findBoard(primaryRef);
  if (!boardRef) notes.push("No GitHub Project is linked to the spec repo; the board link was left empty.");

  const stories: Record<string, Story> = {};
  for (const it of items.filter((i) => i.kind === "story")) stories[it.cliId] = storyFrom(it, items);
  const list = Object.values(stories);
  const maxNumber = Math.max(0, ...list.map((s) => Number(s.id.slice(2))));

  // 4. the step
  let step: StepName;
  let completed = false;
  if (list.length > 0) {
    const live = list.filter((s) => !["removed", "split", "descoped"].includes(s.status));
    if (live.every((s) => s.status === "merged")) {
      if (has("reports/handover.md")) completed = true;
      step = has("reviews/review-final.json") ? "handover" : has("reports/test-report.json") ? "final-review" : "final-testing";
    } else step = "build";
  } else if (has("architecture.md") && (await onMain("architecture.md"))) step = "stories";
  else if (has("architecture.md")) {
    step = "design-approve";
    notes.push("The design exists but is not on main: approve it again with mvpb approve.");
  } else step = "design";
  notes.push(`Resumed at step "${step}".`);

  // 5. stories in flight: their branches and PRs
  for (const s of list.filter((x) => x.status === "in_progress" || x.status === "in_review")) {
    const branch = branchFor(s);
    let any = false;
    for (const role of s.repos) {
      const r = repos[role];
      if (!r) continue;
      const abs = join(d.root, r.dir);
      const exists = (await d.git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: abs })).code === 0;
      if (!exists) continue;
      any = true;
      const baselineSha = await out(abs, ["merge-base", "main", branch]);
      const pr = await d.provider.findOpenPullRequest({ owner: r.owner, name: r.name }, branch);
      s.repoState[role] = { baselineSha, ...(pr ? { prNumber: pr.number, prUrl: pr.url, headSha: pr.headSha } : {}) };
    }
    if (any) s.branch = branch;
    else {
      s.status = "todo";
      notes.push(`${s.id} was in progress on the board but has no branch here; it will be started again.`);
    }
  }
  const blocked = list.filter((s) => s.status === "blocked").map((s) => s.id);
  if (blocked.length) notes.push(`Blocked stories (${blocked.join(", ")}) need your decision; their attempt counts were reset to the maximum.`);
  notes.push("The CI mode was set to actions; run mvpb ci fallback if you use the CLI-posted mvpb/checks status.");
  notes.push("Plan approvals cannot be recovered from the board; they were re-recorded from the files now on disk.");

  // 6. assemble and save
  const wavesReviewed = existsSync(join(d.root, openspecDir, "reviews"))
    ? readdirSync(join(d.root, openspecDir, "reviews"))
        .map((f) => f.match(/^review-wave-(\d+)\.json$/)?.[1])
        .filter((x): x is string => !!x)
        .map(Number)
    : [];
  const state = newState(`b-rebuilt-${randomBytes(3).toString("hex")}`, step);
  // a single repo with no apps/api has no backend; the rest is judged from marker files
  const rebuiltTech = techOf(d.root, separate ? api?.dir : found[0]!.dir, separate ? web?.dir ?? found[0]!.dir : found[0]!.dir, separate);
  state.setup = {
    platform: "github",
    name,
    owner,
    repoMode: "create-new",
    layout,
    ...rebuiltTech,
    stack: `${rebuiltTech.frontend}+${rebuiltTech.backend}+${rebuiltTech.database}`,
    board: boardRef ? "yes" : "no",
    openspecDir,
    repos: repoMap,
    ciMode: "actions",
    ...(boardRef ? { boardInfo: { id: boardRef.id, url: boardRef.url } } : {}),
  };
  state.stories = stories;
  state.nextStoryNumber = maxNumber + 1;
  state.wavesReviewed = wavesReviewed;
  state.completed = completed;
  state.finalReviewPassed = completed;
  const hash = makeHasher(d.root);
  const at = new Date().toISOString();
  for (const approval of ["approve", "design-approve"] as const) {
    if (STEPS.indexOf(step) <= STEPS.indexOf(approval)) continue;
    // the same file list the engine hashes: design approval covers every specs/ file too
    const specFiles =
      approval === "design-approve"
        ? listFilesUnder(join(d.root, openspecDir, "specs")).sort().map((f) => `${openspecDir}/specs/${f}`)
        : [];
    const files = approvalFiles(approval, openspecDir, specFiles).filter((f) => existsSync(join(d.root, f)));
    if (files.length) state.approvals[approval] = { hash: hash(files, openspecDir), at };
  }
  saveState(d.root, state);
  return { state, notes };
}

/** Best guess at the technology of a rebuilt product, judged from the files in its repo(s). */
function techOf(root: string, apiRepoDir: string | undefined, webRepoDir: string, separate: boolean): { frontend: string; backend: string; database: string } {
  const has = (dir: string, ...names: string[]) => names.some((n) => existsSync(join(dir, n)));
  const read = (dir: string, name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
  const webDir = separate ? join(root, webRepoDir) : join(root, webRepoDir, "apps", "web");
  const web = existsSync(webDir) ? webDir : join(root, webRepoDir);
  const pkg = read(web, "package.json");
  const frontend = /"next"/.test(pkg) ? "nextjs" : /"@angular\/core"/.test(pkg) ? "angular" : /"vue"/.test(pkg) ? "vue" : /"svelte"/.test(pkg) ? "svelte" : /"react"/.test(pkg) ? "react" : "unknown";
  if (!apiRepoDir) return { frontend, backend: "none", database: "none" };
  const apiDir = separate ? join(root, apiRepoDir) : join(root, apiRepoDir, "apps", "api");
  if (!separate && !existsSync(apiDir)) return { frontend, backend: "none", database: "none" };
  const backend = has(apiDir, "manage.py") ? "django" : has(apiDir, "pom.xml", "build.gradle", "build.gradle.kts") ? "spring" : has(apiDir, "go.mod") ? "go" : has(apiDir, "Gemfile") ? "rails" : has(apiDir, "composer.json") ? "laravel" : has(apiDir, "Cargo.toml") ? "rust" : has(apiDir, "requirements.txt", "pyproject.toml") ? "python" : has(apiDir, "package.json") ? "node-express" : "unknown";
  const hint = `${read(apiDir, "docker-compose.yml")}${read(apiDir, "mvpb.json")}${read(join(root, apiRepoDir), "docker-compose.yml")}${read(join(root, apiRepoDir), "mvpb.json")}`.toLowerCase();
  const database = /postgres/.test(hint) ? "postgres" : /mysql|mariadb/.test(hint) ? "mysql" : /mongo/.test(hint) ? "mongodb" : /sqlserver|mssql/.test(hint) ? "sqlserver" : /sqlite/.test(hint) ? "sqlite" : "unknown";
  return { frontend, backend, database };
}
