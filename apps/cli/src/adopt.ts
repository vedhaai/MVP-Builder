import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import type { RepoRole } from "@mvpb/core";

/** Never imported: tool output, the agent's own files, and anything that can hold a secret. */
const SKIP = new Set([
  ".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", "target", "coverage", ".DS_Store", "Thumbs.db",
  ".mvpb", ".claude", ".agents", ".gemini", ".cursor", ".continue", ".codex", ".crew", ".crewai", "AGENTS.md", "CLAUDE.md", "GEMINI.md",
  "mvpb-autopilot.log", "openspec", ".mvpb-results",
]);
const SECRET = /^(\.env(rc)?(\..+)?|.*\.(pem|key|p12|pfx)|id_rsa.*|credentials\.json)$/i;
const isSecret = (name: string): boolean => SECRET.test(name) && name !== ".env.example";

/** Where in the workspace the user's existing code is, as folders relative to the workspace root ("." is the root itself). */
export function validateAdopt(root: string, paths: string[]): string[] {
  const out: string[] = [];
  for (const p of paths) {
    const abs = resolve(root, p);
    const rel = relative(root, abs);
    if (rel.startsWith("..") || resolve(rel) === rel) throw new Error(`${p} is outside the workspace folder.`);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error(`${p} is not a folder in the workspace.`);
    out.push(rel === "" ? "." : rel.split(sep).join("/"));
  }
  return [...new Set(out)];
}

const WEB = new Set(["web", "frontend", "client", "ui", "app"]);
const API = new Set(["api", "backend", "server", "service"]);

/** The repo each adopted folder goes into. One repo: all of it. Separate repos: web and api folders by name, the rest to spec. */
export function adoptTarget(folder: string, roles: RepoRole[]): RepoRole {
  if (roles.length === 1) return roles[0]!;
  const n = basename(folder).toLowerCase();
  if (WEB.has(n) && roles.includes("web")) return "web";
  if (API.has(n) && roles.includes("api")) return "api";
  return roles.includes("spec") ? "spec" : roles[0]!;
}

function copyInto(src: string, dest: string, isRoot: boolean, others: string[], copied: { n: number }): void {
  mkdirSync(dest, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    if (SKIP.has(e.name) || isSecret(e.name)) continue;
    const from = join(src, e.name);
    // at the workspace root, another adopted folder is copied on its own; a folder that is not adopted stays where it is
    if (isRoot && e.isDirectory() && others.includes(from)) continue;
    const to = join(dest, e.name);
    if (e.isDirectory()) copyInto(from, to, false, others, copied);
    else if (!existsSync(to)) {
      cpSync(from, to);
      copied.n++;
    }
  }
}

/**
 * Copy the user's existing code into the cloned repos, so the first commit of each repo carries it.
 * Placement: one repo and one adopted folder: its contents are the repo root. One repo and several folders: each keeps its
 * folder name. Separate repos: a web or api folder becomes the root of that repo, anything else goes under its name in spec.
 * Folder "." is the workspace root: its files go in, its subfolders only when they are not adopted on their own or a repo clone.
 * Never copies .git, dependencies, build output, the agents' files or secret files. Files already in the repo win.
 * Returns how many files were copied.
 */
export function importExisting(opts: {
  root: string;
  adopt: string[];
  roles: RepoRole[];
  repoDirs: Partial<Record<RepoRole, string>>;
}): number {
  const copied = { n: 0 };
  const rootAbs = resolve(opts.root);
  const cloneDirs = Object.values(opts.repoDirs).map((d) => join(rootAbs, d));
  const adoptedAbs = opts.adopt.map((a) => resolve(rootAbs, a)).filter((a) => a !== rootAbs);
  for (const folder of opts.adopt) {
    const role = adoptTarget(folder, opts.roles);
    const repoDir = opts.repoDirs[role];
    if (!repoDir) continue;
    const repoAbs = join(rootAbs, repoDir);
    const asRoot = folder === "." || (opts.roles.length === 1 ? opts.adopt.length === 1 : role === "web" || role === "api");
    copyInto(resolve(rootAbs, folder), asRoot ? repoAbs : join(repoAbs, basename(folder)), folder === ".", [...adoptedAbs, ...cloneDirs], copied);
  }
  return copied.n;
}
