import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Layout = "monorepo" | "separate";
export * from "./bootstrap.js";
export * from "./guide.js";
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

export const STACK_IDS = ["react-node-postgres", "react-django-postgres", "react-static"] as const;

/** The static website stack: one repo, a React (Vite) site, no API and no database. */
export const isStaticStack = (stack: string): boolean => stack === "react-static";

/** React + TypeScript web app with a Django API (Python) on Postgres. */
export const isDjangoStack = (stack: string): boolean => stack === "react-django-postgres";

const isKnownStack = (stack: string): boolean => (STACK_IDS as readonly string[]).includes(stack);

/**
 * The React web app (and the static site built from it) lives in the Express template folder;
 * the Django stack reuses it and adds its own API, root files and CI.
 */
const WEB_DIR = "react-node-postgres";
const DJANGO_DIR = "react-django-postgres";

/** Web app files the static site does not use: sign-in pages, the API client and their tests. */
const STATIC_EXCLUDE = new Set([
  "src/pages/Login.tsx",
  "src/pages/Register.tsx",
  "src/pages/Dashboard.tsx",
  "src/lib/api.ts",
  "src/lib/validate.ts",
  "src/lib/validate.test.ts",
  "e2e/auth.spec.ts",
]);

const here = dirname(fileURLToPath(import.meta.url));
// In the repo the stacks sit next to src/dist; in the published bundle they sit in ./templates.
const filesDir = (dir: string) => {
  const bundled = join(here, "templates", dir, "files");
  return existsSync(bundled) ? bundled : join(here, "..", dir, "files");
};

/** npm drops .gitignore from packages, so it ships as gitignore.template. */
const RENAMES: Record<string, string> = { "gitignore.template": ".gitignore", "dockerignore.template": ".dockerignore" };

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
function layer(
  target: Map<string, string>,
  dir: string,
  source: string,
  into: string,
  opts: RenderOptions,
  exclude?: ReadonlySet<string>,
): void {
  const root = join(filesDir(dir), source);
  for (const rel of walk(root)) {
    if (exclude?.has(rel)) continue;
    const parts = rel.split("/");
    const file = parts.pop()!;
    const out = [...(into ? [into] : []), ...parts, RENAMES[file] ?? file].join("/");
    target.set(out, fill(readFileSync(join(root, rel), "utf8"), opts));
  }
}

function lockfile(dir: string, name: string): string | undefined {
  const p = join(filesDir(dir), "locks", `${name}.yaml`);
  return existsSync(p) ? readFileSync(p, "utf8") : undefined;
}

const toFiles = (m: Map<string, string>): RenderedFile[] =>
  [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => ({ path, content }));

/** Render a stack template for a layout. Pure: returns files per repo role, writes nothing. */
export function renderTemplate(opts: RenderOptions): RenderedRepos {
  if (!isKnownStack(opts.stack)) throw new Error(`Unknown stack ${opts.stack}`);
  const s = opts.stack;
  if (isStaticStack(s)) {
    if (opts.layout !== "monorepo") throw new Error("A static website is a single repo; use the monorepo layout.");
    const site = new Map<string, string>();
    layer(site, WEB_DIR, "web", "", opts, STATIC_EXCLUDE);
    layer(site, WEB_DIR, "static", "", opts);
    // same dependencies as the web app, so its lockfile fits
    const lock = lockfile(WEB_DIR, "web");
    if (lock) site.set("pnpm-lock.yaml", lock);
    return { main: toFiles(site) };
  }
  // The API folder differs per stack; the React web app is shared.
  const api = isDjangoStack(s) ? DJANGO_DIR : WEB_DIR;
  if (opts.layout === "monorepo") {
    const main = new Map<string, string>();
    layer(main, api, "monorepo", "", opts);
    layer(main, api, "api", "apps/api", opts);
    layer(main, api, "monorepo-api", "apps/api", opts);
    layer(main, WEB_DIR, "web", "apps/web", opts);
    // the Express template's web overlay starts its API with pnpm; Django brings its own
    layer(main, WEB_DIR, "monorepo-web", "apps/web", opts, isDjangoStack(s) ? new Set(["playwright.config.ts"]) : undefined);
    if (isDjangoStack(s)) layer(main, api, "monorepo-web", "apps/web", opts);
    const lock = lockfile(api, "monorepo");
    if (lock) main.set("pnpm-lock.yaml", lock);
    return { main: toFiles(main) };
  }
  const web = new Map<string, string>();
  layer(web, WEB_DIR, "web", "", opts);
  layer(web, WEB_DIR, "separate-web", "", opts);
  const webLock = lockfile(WEB_DIR, "web");
  if (webLock) web.set("pnpm-lock.yaml", webLock);

  const apiRepo = new Map<string, string>();
  layer(apiRepo, api, "api", "", opts);
  layer(apiRepo, api, "separate-api", "", opts);
  const apiLock = lockfile(api, "api");
  if (apiLock) apiRepo.set("pnpm-lock.yaml", apiLock);

  const spec = new Map<string, string>();
  layer(spec, WEB_DIR, "separate-spec", "", opts);
  return { spec: toFiles(spec), web: toFiles(web), api: toFiles(apiRepo) };
}

export interface RunGuideOptions {
  stack: string;
  layout: Layout;
  title: string;
  /** Repo role -> folder name in the workspace. */
  dirs: Partial<Record<RepoRole, string>>;
}

/**
 * What to say when the whole build is finished: start the server, check it, and a thank-you.
 * Short and copy-pasteable; the full guide is in the handover report.
 */
export function finishMessage(o: RunGuideOptions & { repos?: string[]; report?: string }): string {
  if (!isKnownStack(o.stack)) throw new Error(`Unknown stack ${o.stack}`);
  const db = "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app";
  if (isStaticStack(o.stack)) {
    return [
      "The project is done.",
      `${o.title} is built, tested and merged.${o.repos?.length ? ` Repositories: ${o.repos.join(", ")}.` : ""}`,
      "",
      "You can start the site now and check it yourself:",
      `  cd ${o.dirs.main ?? "app"}`,
      "  pnpm install",
      "  pnpm dev      # the site on http://localhost:3000",
      "",
      "Then open http://localhost:3000 and click through the pages.",
      `The full run guide, test results and decisions are in ${o.report ?? "the handover report"}.`,
      "",
      "Thank you from MVP Builder.",
    ].join("\n");
  }
  const djangoDb = "DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/app";
  const steps = isDjangoStack(o.stack)
    ? o.layout === "monorepo"
      ? [
          `cd ${o.dirs.main ?? "app"}`,
          "docker compose up -d --wait",
          "pnpm install",
          "python -m venv .venv && . .venv/bin/activate      # Windows: .venv\\Scripts\\activate",
          "python -m pip install -r apps/api/requirements-dev.txt",
          `${djangoDb} pnpm db:migrate`,
          `cd apps/api && ${djangoDb} python manage.py runserver 4000      # API on http://localhost:4000 (run this in one terminal)`,
          "pnpm --filter ./apps/web dev            # web app on http://localhost:3000 (run this in another, from the repo root)",
        ]
      : [
          `cd ${o.dirs.api ?? "api"}`,
          "docker compose up -d --wait",
          "python -m venv .venv && . .venv/bin/activate      # Windows: .venv\\Scripts\\activate",
          "python -m pip install -r requirements-dev.txt",
          `export ${djangoDb} && python manage.py migrate`,
          "python manage.py runserver 4000      # API on http://localhost:4000 (run this in one terminal)",
          `cd ../${o.dirs.web ?? "web"} && pnpm install && pnpm dev      # web app on http://localhost:3000 (run this in another)`,
        ]
    : o.layout === "monorepo"
      ? [
          `cd ${o.dirs.main ?? "app"}`,
          "docker compose up -d --wait",
          "pnpm install",
          `${db} pnpm db:migrate`,
          `${db} pnpm --filter ./apps/api dev      # API on http://localhost:4000 (run this in one terminal)`,
          "pnpm --filter ./apps/web dev            # web app on http://localhost:3000 (run this in another)",
        ]
      : [
          `cd ${o.dirs.api ?? "api"}`,
          "docker compose up -d --wait",
          "pnpm install",
          `${db} pnpm db:migrate`,
          `${db} pnpm dev      # API on http://localhost:4000 (run this in one terminal)`,
          `cd ../${o.dirs.web ?? "web"} && pnpm install && pnpm dev      # web app on http://localhost:3000 (run this in another)`,
        ];
  return [
    "The project is done.",
    `${o.title} is built, tested and merged.${o.repos?.length ? ` Repositories: ${o.repos.join(", ")}.` : ""}`,
    "",
    "You can start the server now and check it yourself:",
    ...steps.map((s) => `  ${s}`),
    "",
    "Then open http://localhost:3000, create an account, sign in and try what you asked for.",
    `The full run guide, test results and decisions are in ${o.report ?? "the handover report"}.`,
    "",
    "Thank you from MVP Builder.",
  ].join("\n");
}

/** How to run the finished product on a laptop. Specific to the stack, so it lives with the template. */
export function localRunGuide(o: RunGuideOptions): string {
  if (!isKnownStack(o.stack)) throw new Error(`Unknown stack ${o.stack}`);
  if (isStaticStack(o.stack)) {
    return [
      `# Run ${o.title} locally`,
      "",
      "## What you need",
      "",
      "- Node.js 22 or newer, and pnpm (`corepack enable` turns it on)",
      "- Git",
      "",
      "## Start it",
      "",
      "```",
      `cd ${o.dirs.main ?? "app"}`,
      "pnpm install",
      "pnpm dev        # http://localhost:3000",
      "```",
      "",
      "## Build and publish",
      "",
      "```",
      "pnpm build      # writes the site to dist/",
      "pnpm start      # serves dist/ at http://localhost:3000 to check it",
      "```",
      "",
      "`dist/` is plain HTML, CSS and JavaScript. Upload it to any static host (GitHub Pages, Azure Static Web Apps, Netlify, an S3 bucket) and set the host to answer unknown paths with `index.html`, because the site uses client-side routing.",
      "",
      "## Check it",
      "",
      "```",
      "pnpm lint && pnpm typecheck && pnpm test",
      "pnpm build && pnpm e2e        # Playwright against the built site, with accessibility checks",
      "```",
      "",
      "There is no server, database or sign-in, so there are no settings to configure.",
    ].join("\n");
  }
  if (isDjangoStack(o.stack)) return djangoRunGuide(o);
  const prereq = [
    "## What you need",
    "",
    "- Node.js 22 or newer, and pnpm (`corepack enable` turns it on)",
    "- Docker, for the local PostgreSQL database",
    "- Git",
    "",
  ];
  const envTable = [
    "## Settings",
    "",
    "| Variable | Used by | Default |",
    "|---|---|---|",
    "| `DATABASE_URL` | API and its tests | `postgres://postgres:postgres@localhost:5432/app` (tests use `.../app_test`) |",
    "| `PORT` | API | `4000` |",
    "| `API_URL` | web, at build and start (where `/api` is proxied) | `http://localhost:4000` |",
    "",
    "The passwords in `docker-compose.yml` are development defaults for your own machine only.",
    "",
  ];
  if (o.layout === "monorepo") {
    const dir = o.dirs.main ?? "app";
    return [
      `# Run ${o.title} locally`,
      "",
      ...prereq,
      "## Start it",
      "",
      "```",
      `cd ${dir}`,
      "docker compose up -d --wait        # PostgreSQL on :5432 (databases: app, app_test)",
      "pnpm install",
      "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app pnpm db:migrate",
      "```",
      "",
      "In one terminal:",
      "```",
      "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app pnpm --filter ./apps/api dev",
      "```",
      "In another:",
      "```",
      "pnpm --filter ./apps/web dev",
      "```",
      "",
      "Open http://localhost:3000 (the API answers at http://localhost:4000/health).",
      "",
      "## Check it",
      "",
      "```",
      "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app_test pnpm lint && pnpm typecheck && pnpm test",
      "pnpm e2e        # builds, migrates and runs the browser tests on the full stack",
      "```",
      "",
      "## Stop and reset",
      "",
      "```",
      "docker compose down        # stop, keep the data",
      "docker compose down -v     # stop and delete the data",
      "```",
      "",
      ...envTable,
    ].join("\n");
  }
  const api = o.dirs.api ?? "api";
  const web = o.dirs.web ?? "web";
  return [
    `# Run ${o.title} locally`,
    "",
    ...prereq,
    "## Start the API",
    "",
    "```",
    `cd ${api}`,
    "docker compose up -d --wait        # PostgreSQL on :5432",
    "pnpm install",
    "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app pnpm db:migrate",
    "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app pnpm dev      # http://localhost:4000",
    "```",
    "",
    "## Start the web app",
    "",
    "In another terminal:",
    "```",
    `cd ${web}`,
    "pnpm install",
    "pnpm dev                            # http://localhost:3000, proxies /api to the API",
    "```",
    "",
    "## Check it",
    "",
    "```",
    `cd ${api} && DATABASE_URL=postgres://postgres:postgres@localhost:5432/app_test pnpm lint && pnpm typecheck && pnpm test`,
    `cd ${web} && pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm e2e   # the API is mocked here`,
    "```",
    "",
    "## Stop and reset",
    "",
    "```",
    `cd ${api} && docker compose down -v`,
    "```",
    "",
    ...envTable,
  ].join("\n");
}

const DJANGO_DB = "postgres://postgres:postgres@127.0.0.1:5432/app";
const DJANGO_TEST_DB = "postgres://postgres:postgres@127.0.0.1:5432/app_test";

/** The run guide for the Django stack: Python virtualenv for the API, pnpm for the web app. */
function djangoRunGuide(o: RunGuideOptions): string {
  const prereq = [
    "## What you need",
    "",
    "- Node.js 22 or newer, and pnpm (`corepack enable` turns it on)",
    "- Python 3.12 or newer",
    "- Docker, for the local PostgreSQL database",
    "- Git",
    "",
  ];
  const envTable = [
    "## Settings",
    "",
    "| Variable | Used by | Default |",
    "|---|---|---|",
    `| \`DATABASE_URL\` | API and its tests | \`${DJANGO_DB}\` (tests use \`.../app_test\`) |`,
    "| `PORT` | API in production (gunicorn) | `4000` |",
    "| `SECRET_KEY` | API; required when `DJANGO_ENV=production` | a development-only value |",
    "| `DJANGO_ENV` | API; `production` turns on secure cookies | unset |",
    "| `ALLOWED_HOSTS` | API, comma-separated host names | `localhost,127.0.0.1,testserver` |",
    "| `API_URL` | web, at build and start (where `/api` is proxied) | `http://localhost:4000` |",
    "",
    "The passwords in `docker-compose.yml` are development defaults for your own machine only.",
    "",
  ];
  if (o.layout === "monorepo") {
    const dir = o.dirs.main ?? "app";
    return [
      `# Run ${o.title} locally`,
      "",
      ...prereq,
      "## Start it",
      "",
      "```",
      `cd ${dir}`,
      "docker compose up -d --wait        # PostgreSQL on :5432 (databases: app, app_test)",
      "pnpm install",
      "python -m venv .venv",
      ". .venv/bin/activate               # Windows: .venv\\Scripts\\activate",
      "python -m pip install -r apps/api/requirements-dev.txt",
      `DATABASE_URL=${DJANGO_DB} pnpm db:migrate`,
      "```",
      "",
      "In one terminal (with the virtualenv active):",
      "```",
      `cd apps/api && DATABASE_URL=${DJANGO_DB} python manage.py runserver 4000`,
      "```",
      "In another, from the repository root:",
      "```",
      "pnpm --filter ./apps/web dev",
      "```",
      "",
      "Open http://localhost:3000 (the API answers at http://localhost:4000/health).",
      "",
      "## Check it",
      "",
      "```",
      `DATABASE_URL=${DJANGO_TEST_DB} pnpm lint && pnpm typecheck && pnpm test`,
      "pnpm e2e        # builds the web app, migrates and runs the browser tests on the full stack",
      "```",
      "",
      "## Stop and reset",
      "",
      "```",
      "docker compose down        # stop, keep the data",
      "docker compose down -v     # stop and delete the data",
      "```",
      "",
      ...envTable,
    ].join("\n");
  }
  const api = o.dirs.api ?? "api";
  const web = o.dirs.web ?? "web";
  return [
    `# Run ${o.title} locally`,
    "",
    ...prereq,
    "## Start the API",
    "",
    "```",
    `cd ${api}`,
    "docker compose up -d --wait        # PostgreSQL on :5432",
    "python -m venv .venv",
    ". .venv/bin/activate               # Windows: .venv\\Scripts\\activate",
    "python -m pip install -r requirements-dev.txt",
    `export DATABASE_URL=${DJANGO_DB}`,
    "python manage.py migrate",
    "python manage.py runserver 4000    # http://localhost:4000",
    "```",
    "",
    "## Start the web app",
    "",
    "In another terminal:",
    "```",
    `cd ${web}`,
    "pnpm install",
    "pnpm dev                            # http://localhost:3000, proxies /api to the API",
    "```",
    "",
    "## Check it",
    "",
    "```",
    `cd ${api} && DATABASE_URL=${DJANGO_TEST_DB} python -m pytest && python -m ruff check . && python -m mypy .`,
    `cd ${web} && pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm e2e   # the API is mocked here`,
    "```",
    "",
    "## Stop and reset",
    "",
    "```",
    `cd ${api} && docker compose down -v`,
    "```",
    "",
    ...envTable,
  ].join("\n");
}
