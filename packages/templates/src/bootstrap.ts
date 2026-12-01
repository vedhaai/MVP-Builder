import type { Layout, RenderedFile, RenderedRepos, RepoRole } from "./index.js";

/** The technology chosen at setup. Values are catalog ids ("react", "django") or typed text. */
export interface Tech {
  frontend: string;
  backend: string;
  database: string;
  /** Extra libraries the user wants used: an ORM, a UI library, auth, state, styling. */
  extras?: string[];
}

export interface BootstrapOptions {
  tech: Tech;
  layout: Layout;
  name: string;
  title: string;
  owner: string;
}

const NONE = "none";

/** What the technology choice means for the build, in plain words. Used by READMEs and the agent. */
export function techSummary(t: Tech): string[] {
  return [
    `- Frontend: ${t.frontend}`,
    `- Backend: ${t.backend === NONE ? "none (no API, no server code)" : t.backend}`,
    `- Database: ${t.database === NONE ? "none" : t.database}`,
    ...(t.extras && t.extras.length > 0 ? [`- Also use: ${t.extras.join(", ")}`] : []),
  ];
}

const GITIGNORE = [
  "# dependencies and build output",
  "node_modules/",
  ".venv/",
  "__pycache__/",
  "dist/",
  "build/",
  "target/",
  "bin/",
  "obj/",
  "vendor/",
  "# local settings and secrets",
  ".env",
  ".env.*",
  "!.env.example",
  "# tool output",
  ".mvpb-results/",
  "*.log",
  ".DS_Store",
  "",
].join("\n");

const file = (path: string, content: string): RenderedFile => ({ path, content });

/**
 * What every repo starts with: a README, a .gitignore and nothing technology-specific. The app
 * itself (project files, tests, mvpb.json, the CI workflow) is scaffolded by the coding agent in the
 * first story, using the technology the user chose. Pure: returns files, writes nothing.
 */
export function bootstrapRepos(o: BootstrapOptions): RenderedRepos {
  const role = (r: RepoRole, what: string): RenderedFile[] => [
    file(
      "README.md",
      [
        `# ${o.title}`,
        "",
        what,
        "",
        "Technology:",
        ...techSummary(o.tech),
        "",
        "Built with MVP Builder. The app is scaffolded in the first story; this README is replaced with run instructions then.",
        "",
      ].join("\n"),
    ),
    file(".gitignore", GITIGNORE),
  ];
  if (o.layout === "monorepo") {
    return { main: role("main", `Web app, API and specs live in this repository (https://github.com/${o.owner}/${o.name}).`) };
  }
  return {
    spec: [file("README.md", `# ${o.title} spec\n\nRequirements, design and specs. Code lives in https://github.com/${o.owner}/${o.name}-web and https://github.com/${o.owner}/${o.name}-api.\n`)],
    web: role("web", `The web app. API: https://github.com/${o.owner}/${o.name}-api. Spec: https://github.com/${o.owner}/${o.name}-spec.`),
    api: role("api", `The API. Web app: https://github.com/${o.owner}/${o.name}-web. Spec: https://github.com/${o.owner}/${o.name}-spec.`),
  };
}
