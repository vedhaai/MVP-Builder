#!/usr/bin/env node
/**
 * Proves the stack template works: renders each layout into a temp folder, installs from the
 * shipped lockfile, and runs lint, typecheck, unit tests, build, migrations and Playwright.
 *
 *   node scripts/verify-templates.mjs [monorepo|separate|static|all]
 *
 * Needs a Postgres reachable at DATABASE_URL (default postgres://postgres:postgres@localhost:5432/app_test)
 * and a built @mvpb/templates (pnpm build). Regenerate the lockfiles in
 * packages/templates/<stack>/files/locks whenever a template package.json changes: run `pnpm install`
 * in a rendered copy and copy its pnpm-lock.yaml back.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const which = process.argv[2] ?? "all";
const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/app_test";
const { renderTemplate } = await import(pathToFileURL(join(import.meta.dirname, "../packages/templates/dist/index.js")).href);

let failed = 0;

function step(cwd, label, command) {
  const started = Date.now();
  const res = spawnSync(command, { cwd, shell: true, encoding: "utf8", env: { ...process.env, DATABASE_URL: databaseUrl, CI: "" } });
  const ok = res.status === 0;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  if (!ok) {
    failed++;
    console.log(`${res.stdout ?? ""}${res.stderr ?? ""}`.split("\n").slice(-40).join("\n"));
  }
  return ok;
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
  const repos = renderTemplate({ stack: "react-node-postgres", layout: "monorepo", name: "shop", title: "Team Shop", owner: "alice" });
  const dir = join(work, "shop");
  write(dir, repos.main);
  if (common(dir, "monorepo")) {
    step(dir, "monorepo: install browser", "pnpm --filter ./apps/web exec playwright install chromium");
    step(dir, "monorepo: build + migrate + e2e (full stack)", "pnpm e2e");
  }
}

if (which === "all" || which === "separate") {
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

console.log(failed ?`\n${failed} step(s) failed` : "\nAll template checks passed");
process.exit(failed ? 1 : 0);
