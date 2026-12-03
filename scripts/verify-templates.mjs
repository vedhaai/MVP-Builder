#!/usr/bin/env node
/**
 * Proves the stack template works: renders each layout into a temp folder, installs from the
 * shipped lockfile, and runs lint, typecheck, unit tests, build, migrations and Playwright.
 *
 *   node scripts/verify-templates.mjs [monorepo|separate|static|django|django-separate|all]
 *
 * Needs a Postgres reachable at DATABASE_URL (default postgres://postgres:postgres@127.0.0.1:5432/app_test)
 * and a built @mvpb/templates (pnpm build). Regenerate the lockfiles in
 * packages/templates/<stack>/files/locks whenever a template package.json changes: run `pnpm install`
 * in a rendered copy and copy its pnpm-lock.yaml back.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { delimiter } from "node:path";
import { pathToFileURL } from "node:url";

const which = process.argv[2] ?? "all";
const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app_test";
const { renderTemplate } = await import(pathToFileURL(join(import.meta.dirname, "../packages/templates/dist/index.js")).href);

let failed = 0;

// Django steps run with a throwaway virtualenv first on PATH (set up by pythonEnv below).
let venvBin;

function step(cwd, label, command) {
  const started = Date.now();
  const env = { ...process.env, DATABASE_URL: databaseUrl, CI: "" };
  if (venvBin) env.PATH = `${venvBin}${delimiter}${process.env.PATH ?? process.env.Path ?? ""}`;
  const res = spawnSync(command, { cwd, shell: true, encoding: "utf8", env });
  const ok = res.status === 0;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  if (!ok) {
    failed++;
    console.log(`${res.stdout ?? ""}${res.stderr ?? ""}`.split("\n").slice(-40).join("\n"));
  }
  return ok;
}

/**
 * The Node and Django stacks both create `users` and `sessions`, so every scenario that touches the
 * database starts from an empty schema. Needs psql; without it the scenarios share the database as before.
 */
let warnedNoPsql = false;
function resetDatabase(label) {
  const res = spawnSync("psql", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-q", "-c", "drop schema public cascade; create schema public;"], { encoding: "utf8" });
  const ok = res.status === 0;
  if (res.error && !warnedNoPsql) {
    warnedNoPsql = true;
    console.log("WARN  psql not found: scenarios share one database, so the Node and Django stacks can clash on table names");
  } else if (!res.error) {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}: reset database`);
    if (!ok) {
      failed++;
      console.log(`${res.stdout ?? ""}${res.stderr ?? ""}`.trim());
    }
  }
  return res.error ? true : ok;
}

function write(base, files) {
  for (const f of files) {
    const p = join(base, f.path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, f.content);
  }
}

function common(dir, name) {
  return (
    step(dir, `${name}: install --frozen-lockfile`, "pnpm install --frozen-lockfile") &&
    step(dir, `${name}: lint`, "pnpm lint") &&
    step(dir, `${name}: typecheck`, "pnpm typecheck") &&
    step(dir, `${name}: unit tests`, "pnpm test")
  );
}

const work = mkdtempSync(join(tmpdir(), "mvpb-template-"));
console.log(`Rendering into ${work}\nDatabase: ${databaseUrl.replace(/:[^:@/]*@/, ":***@")}\n`);

if (which === "all" || which === "monorepo") {
  resetDatabase("monorepo");
  const repos = renderTemplate({ stack: "react-node-postgres", layout: "monorepo", name: "shop", title: "Team Shop", owner: "alice" });
  const dir = join(work, "shop");
  write(dir, repos.main);
  if (common(dir, "monorepo")) {
    step(dir, "monorepo: install browser", "pnpm --filter ./apps/web exec playwright install chromium");
    step(dir, "monorepo: build + migrate + e2e (full stack)", "pnpm e2e");
  }
}

if (which === "all" || which === "separate") {
  resetDatabase("separate");
  const repos = renderTemplate({ stack: "react-node-postgres", layout: "separate", name: "shop", title: "Team Shop", owner: "alice" });
  for (const role of ["api", "web"]) write(join(work, `shop-${role}`), repos[role]);
  const api = join(work, "shop-api");
  if (common(api, "api repo")) {
    step(api, "api repo: build", "pnpm build");
    step(api, "api repo: migrate (twice, second is a no-op)", "pnpm db:migrate && pnpm db:migrate");
  }
  const web = join(work, "shop-web");
  if (common(web, "web repo")) {
    step(web, "web repo: install browser", "pnpm exec playwright install chromium");
    step(web, "web repo: build + e2e (API mocked)", "pnpm build && pnpm e2e");
  }
}

if (which === "all" || which === "static") {
  const repos = renderTemplate({ stack: "react-static", layout: "monorepo", name: "site", title: "Team Site", owner: "alice" });
  const dir = join(work, "site");
  write(dir, repos.main);
  if (common(dir, "static site")) {
    step(dir, "static site: install browser", "pnpm exec playwright install chromium");
    step(dir, "static site: build + e2e", "pnpm build && pnpm e2e");
  }
}

function pythonEnv(dir) {
  const venv = join(dir, ".venv-verify");
  const python = process.env.PYTHON ?? "python";
  const made = spawnSync(python, ["-m", "venv", venv], { encoding: "utf8" });
  if (made.status !== 0) {
    failed++;
    console.log(`FAIL  python venv\n${made.stderr}`);
    return false;
  }
  venvBin = join(venv, process.platform === "win32" ? "Scripts" : "bin");
  return true;
}

if (which === "all" || which === "django") {
  resetDatabase("django monorepo");
  const repos = renderTemplate({ stack: "react-django-postgres", layout: "monorepo", name: "shop", title: "Team Shop", owner: "alice" });
  const dir = join(work, "dj-shop");
  write(dir, repos.main);
  if (
    pythonEnv(work) &&
    step(dir, "django monorepo: install --frozen-lockfile", "pnpm install --frozen-lockfile") &&
    step(dir, "django monorepo: pip install", "python -m pip install -r apps/api/requirements-dev.txt") &&
    step(dir, "django monorepo: migrate", "pnpm db:migrate") &&
    step(dir, "django monorepo: lint", "pnpm lint") &&
    step(dir, "django monorepo: typecheck", "pnpm typecheck") &&
    step(dir, "django monorepo: unit tests (as mvpb runs them)", "pnpm test:json")
  ) {
    step(dir, "django monorepo: install browser", "pnpm --filter ./apps/web exec playwright install chromium");
    step(dir, "django monorepo: build + migrate + e2e (full stack)", "pnpm e2e");
  }
  venvBin = undefined;
}

if (which === "all" || which === "django-separate") {
  resetDatabase("django api repo");
  const repos = renderTemplate({ stack: "react-django-postgres", layout: "separate", name: "shop", title: "Team Shop", owner: "alice" });
  for (const role of ["api", "web"]) write(join(work, `dj-shop-${role}`), repos[role]);
  const api = join(work, "dj-shop-api");
  if (
    pythonEnv(work) &&
    step(api, "django api repo: pip install", "python -m pip install -r requirements-dev.txt") &&
    step(api, "django api repo: lint", "python -m ruff check . && python -m ruff format --check .") &&
    step(api, "django api repo: typecheck", "python -m mypy .") &&
    step(api, "django api repo: unit tests", "python -m pytest --junitxml=.mvpb-results/unit.xml")
  ) {
    step(api, "django api repo: migrate (twice, second is a no-op)", "python manage.py migrate --noinput && python manage.py migrate --noinput");
  }
  venvBin = undefined;
  const web = join(work, "dj-shop-web");
  if (common(web, "django web repo")) {
    step(web, "django web repo: install browser", "pnpm exec playwright install chromium");
    step(web, "django web repo: build + e2e (API mocked)", "pnpm build && pnpm e2e");
  }
}

console.log(failed ?`\n${failed} step(s) failed` : "\nAll template checks passed");
process.exit(failed ? 1 : 0);
