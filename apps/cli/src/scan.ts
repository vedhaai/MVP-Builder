import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";

/** What the workspace folder holds, so `/mvpb:start` can ask the user the right question before building. */
export interface ScanResult {
  /** empty: nothing to review. code: a project is here. files: only non-code files. */
  kind: "empty" | "code" | "files";
  projects: { path: string; markers: string[]; git: boolean; sourceFiles: number }[];
  /** Files and folders that are not code and not tool output: the user decides whether they stay. */
  other: { path: string; why: string }[];
  /** Is this folder already an MVP Builder workspace (has .mvpb/)? */
  workspace: boolean;
}

/** Written by `mvpb init` or the agents themselves: never reported. */
const OURS = new Set([
  ".mvpb", ".claude", ".agents", ".gemini", ".cursor", ".continue", ".codex", ".crew", ".crewai",
  "AGENTS.md", "CLAUDE.md", "GEMINI.md", "mvpb-autopilot.log", "mvpb.json",
]);
const SKIP = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", "target", "coverage", ".DS_Store", "Thumbs.db"]);
const MARKERS = [
  "package.json", "pnpm-workspace.yaml", "pyproject.toml", "requirements.txt", "setup.py", "Pipfile", "go.mod", "Cargo.toml", "pom.xml",
  "build.gradle", "build.gradle.kts", "Gemfile", "composer.json", "Dockerfile", "docker-compose.yml", "tsconfig.json", "deno.json",
];
const SOURCE = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs", ".java", ".kt", ".cs", ".rb", ".php", ".swift", ".c", ".cpp", ".h",
  ".vue", ".svelte", ".sql", ".sh", ".html", ".css", ".scss",
]);
/** Config and docs that belong to a project; not worth asking about. */
const PROJECT_FILES = new Set([".gitignore", ".gitattributes", ".editorconfig", ".env.example", "README.md", "LICENSE", "CHANGELOG.md", ".prettierrc", ".nvmrc"]);
const DEPTH = 4;

function countSource(dir: string, depth = 0): number {
  if (depth > DEPTH) return 0;
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    if (e.isDirectory()) n += countSource(join(dir, e.name), depth + 1);
    else if (SOURCE.has(extname(e.name).toLowerCase())) n++;
  }
  return n;
}

function describeDir(abs: string, rel: string): ScanResult["projects"][number] | undefined {
  const markers = MARKERS.filter((m) => existsSync(join(abs, m)));
  const sourceFiles = countSource(abs);
  const git = existsSync(join(abs, ".git"));
  return markers.length || sourceFiles || git ? { path: rel, markers, git, sourceFiles } : undefined;
}

export function scanWorkspace(root: string): ScanResult {
  const projects: ScanResult["projects"] = [];
  const other: ScanResult["other"] = [];
  let rootSource = 0;
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (OURS.has(e.name) || SKIP.has(e.name)) continue;
    const abs = join(root, e.name);
    if (e.isDirectory()) {
      const p = describeDir(abs, e.name);
      if (p) projects.push(p);
      else if (!e.name.startsWith(".") && readdirSync(abs).length > 0) other.push({ path: `${e.name}/`, why: "folder with no code in it" });
    } else if (SOURCE.has(extname(e.name).toLowerCase())) {
      rootSource++;
    } else if (!MARKERS.includes(e.name) && !PROJECT_FILES.has(e.name)) {
      const kb = Math.max(1, Math.round(statSync(abs).size / 1024));
      other.push({ path: e.name, why: `not code (${extname(e.name) || "no extension"}, ${kb} KB)` });
    }
  }
  const rootMarkers = MARKERS.filter((m) => existsSync(join(root, m)));
  if (rootMarkers.length || rootSource) projects.unshift({ path: ".", markers: rootMarkers, git: existsSync(join(root, ".git")), sourceFiles: rootSource });
  const kind = projects.length ? "code" : other.length ? "files" : "empty";
  return { kind, projects, other, workspace: existsSync(join(root, ".mvpb", "state.json")) };
}

export function describeScan(s: ScanResult): string {
  if (s.kind === "empty") return "Folder is empty: this is a new project.";
  const lines: string[] = [];
  if (s.projects.length) {
    lines.push("Existing code found:");
    for (const p of s.projects) lines.push(`  ${p.path === "." ? "(this folder)" : p.path + "/"}: ${p.sourceFiles} source files${p.markers.length ? `, ${p.markers.join(", ")}` : ""}${p.git ? ", git repo" : ""}`);
  }
  if (s.other.length) {
    lines.push("Other files (not code):");
    for (const o of s.other) lines.push(`  ${o.path}: ${o.why}`);
  }
  return lines.join("\n");
}
