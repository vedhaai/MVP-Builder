import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Layout = "monorepo" | "separate";
export type RepoRole = "main" | "spec" | "web" | "api";

export interface RenderOptions {
  stack: string;
  layout: Layout;
  /** Repo/folder slug, used for package scope and links. */
  name: string;
  /** Human title shown in the app. */
  title: string;
  /** Account that owns the repos (for README links). */
  owner: string;
}

export interface RenderedFile {
  /** Path relative to the repo root, forward slashes. */
  path: string;
  content: string;
}

export type RenderedRepos = Partial<Record<RepoRole, RenderedFile[]>>;

export const STACK_IDS = ["nextjs-node-postgres"] as const;

const here = dirname(fileURLToPath(import.meta.url));
const filesDir = (stack: string) => join(here, "..", stack, "files");

/** npm drops .gitignore from packages, so it ships as gitignore.template. */
const RENAMES: Record<string, string> = { "gitignore.template": ".gitignore" };

function walk(dir: string, prefix = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const abs = join(dir, entry);
    const rel = prefix ? `${prefix}/${entry}` : entry;
    return statSync(abs).isDirectory() ? walk(abs, rel) : [rel];
  });
}

/** Keep titles safe for JSX text and string literals. */
export function safeTitle(title: string, fallback: string): string {
  const t = title.replace(/[^\p{L}\p{N} .,&'-]/gu, "").replace(/\s+/g, " ").trim();
  return t || fallback;
}

function fill(text: string, opts: RenderOptions): string {
  return text
    .replaceAll("{{name}}", opts.name)
    .replaceAll("{{title}}", safeTitle(opts.title, opts.name))
    .replaceAll("{{owner}}", opts.owner);
}

/** Collect files from `source` into `target`, mapped under `into`. Later layers override earlier ones. */
function layer(target: Map<string, string>, stack: string, source: string, into: string, opts: RenderOptions): void {
  const root = join(filesDir(stack), source);
  for (const rel of walk(root)) {
    const parts = rel.split("/");
    const file = parts.pop()!;
    const out = [...(into ? [into] : []), ...parts, RENAMES[file] ?? file].join("/");
    target.set(out, fill(readFileSync(join(root, rel), "utf8"), opts));
  }
}

function lockfile(stack: string, name: string): string | undefined {
  const p = join(filesDir(stack), "locks", `${name}.yaml`);
  return existsSync(p) ? readFileSync(p, "utf8") : undefined;
}

const toFiles = (m: Map<string, string>): RenderedFile[] =>
  [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => ({ path, content }));

/** Render a stack template for a layout. Pure: returns files per repo role, writes nothing. */
export function renderTemplate(opts: RenderOptions): RenderedRepos {
  if (!(STACK_IDS as readonly string[]).includes(opts.stack)) throw new Error(`Unknown stack ${opts.stack}`);
  const s = opts.stack;
  if (opts.layout === "monorepo") {
    const main = new Map<string, string>();
    layer(main, s, "monorepo", "", opts);
    layer(main, s, "api", "apps/api", opts);
    layer(main, s, "web", "apps/web", opts);
    layer(main, s, "monorepo-web", "apps/web", opts);
    const lock = lockfile(s, "monorepo");
    if (lock) main.set("pnpm-lock.yaml", lock);
    return { main: toFiles(main) };
  }
  const web = new Map<string, string>();
  layer(web, s, "web", "", opts);
  layer(web, s, "separate-web", "", opts);
  const webLock = lockfile(s, "web");
  if (webLock) web.set("pnpm-lock.yaml", webLock);

  const api = new Map<string, string>();
  layer(api, s, "api", "", opts);
  layer(api, s, "separate-api", "", opts);
  const apiLock = lockfile(s, "api");
  if (apiLock) api.set("pnpm-lock.yaml", apiLock);

  const spec = new Map<string, string>();
  layer(spec, s, "separate-spec", "", opts);
  return { spec: toFiles(spec), web: toFiles(web), api: toFiles(api) };
}
