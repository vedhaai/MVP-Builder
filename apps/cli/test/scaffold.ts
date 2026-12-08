import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A stand-in for what the agent's scaffold story would merge into a repo: the project's mvpb.json, its CI
 * workflow and a few real test files, so the checks and the test-integrity guard have a baseline to measure.
 * The files in ./scaffold carry a .fixture suffix so the test runner does not pick them up as tests.
 */
export interface ScaffoldFile {
  path: string;
  content: string;
}
export type Scaffold = Partial<Record<"main" | "web" | "api", ScaffoldFile[]>>;

const dir = join(dirname(fileURLToPath(import.meta.url)), "scaffold");

function walk(root: string, prefix = ""): string[] {
  return readdirSync(root).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry}` : entry;
    return statSync(join(root, entry)).isDirectory() ? walk(join(root, entry), rel) : [rel];
  });
}

function filesIn(folder: string): ScaffoldFile[] {
  const root = join(dir, folder);
  return walk(root)
    .sort()
    .map((rel) => ({ path: rel.replace(/\.fixture$/, ""), content: readFileSync(join(root, rel), "utf8") }));
}

/** The scaffold for a layout: one repo (main), or separate web and api repos (the spec repo gets none). */
export function scaffoldFor(layout: "monorepo" | "separate"): Scaffold {
  return layout === "monorepo" ? { main: filesIn("monorepo") } : { web: filesIn("web"), api: filesIn("api") };
}
