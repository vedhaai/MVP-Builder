import { describe, expect, test } from "vitest";
import { bootstrapRepos, finishMessage, genericFinishMessage, genericRunGuide, localRunGuide, renderTemplate, safeTitle, type Layout, type RenderedFile } from "../src/index.js";

const opts = (layout: Layout) => ({ stack: "react-node-postgres", layout, name: "shop", title: "Team Shop", owner: "alice" });
const paths = (files: RenderedFile[] = []) => files.map((f) => f.path);
const find = (files: RenderedFile[] = [], p: string) => files.find((f) => f.path === p);

describe("monorepo variant", () => {
  const out = renderTemplate(opts("monorepo"));
  const main = out.main!;

  test("one repo with web and api apps, root tooling, CI, compose and mvpb.json", () => {
    expect(Object.keys(out)).toEqual(["main"]);
    for (const p of [
      "package.json", "pnpm-workspace.yaml", "turbo.json", "mvpb.json", "docker-compose.yml", "README.md",
      ".gitignore", ".github/workflows/ci.yml", "docker/initdb.sql",
      "apps/api/src/app.ts", "apps/api/migrations/001_init.sql", "apps/api/test/auth.test.ts",
      "apps/web/src/pages/Home.tsx", "apps/web/index.html", "apps/web/vite.config.ts", "apps/web/src/styles/tokens.css", "apps/web/e2e/auth.spec.ts",
      "apps/web/playwright.config.ts", "apps/web/e2e/support.ts", "apps/web/.gitignore",
    ]) {
      expect(paths(main), p).toContain(p);
    }
  });

  test("the e2e support is a no-op because the real API runs", () => {
    expect(find(main, "apps/web/e2e/support.ts")!.content).toContain("nothing is mocked");
    expect(find(main, "apps/web/playwright.config.ts")!.content).toContain("pnpm --dir ../api start");
  });

  test("mvpb.json declares every command the CLI measures, with report paths", () => {
    const cfg = JSON.parse(find(main, "mvpb.json")!.content);
    expect(cfg).toMatchObject({ version: 1, install: expect.any(String), lint: expect.any(String), typecheck: expect.any(String) });
    expect(cfg.unit.reports.map((r: { path: string }) => r.path)).toEqual([
      "apps/api/.mvpb-results/unit.json",
      "apps/web/.mvpb-results/unit.json",
    ]);
    expect(cfg.e2e.reports[0].format).toBe("playwright-json");
  });
});

describe("separate variant", () => {
  const out = renderTemplate(opts("separate"));

  test("three repos: spec, web and api, each self-contained", () => {
    expect(Object.keys(out).sort()).toEqual(["api", "spec", "web"]);
    expect(paths(out.spec)).toEqual(["README.md"]);
    expect(paths(out.web)).toContain("package.json");
    expect(paths(out.web)).toContain("mvpb.json");
    expect(paths(out.web)).toContain(".github/workflows/ci.yml");
    expect(paths(out.api)).toContain("migrations/001_init.sql");
    expect(paths(out.api)).toContain("docker-compose.yml");
    expect(paths(out.api)).not.toContain("apps/api/src/app.ts");
  });

  test("web mocks the API in e2e; api has no browser tests", () => {
    expect(find(out.web, "e2e/support.ts")!.content).toContain("page.route");
    expect(paths(out.api).some((p) => p.includes("e2e"))).toBe(false);
  });

  test("code repos link to the spec repo from their README", () => {
    expect(find(out.web, "README.md")!.content).toContain("https://github.com/alice/shop-spec");
    expect(find(out.api, "README.md")!.content).toContain("https://github.com/alice/shop-spec");
    expect(find(out.spec, "README.md")!.content).toContain("https://github.com/alice/shop-web");
  });

  test("each code repo declares its own mvpb.json commands", () => {
    expect(JSON.parse(find(out.api, "mvpb.json")!.content).services).toContain("docker compose");
    expect(JSON.parse(find(out.web, "mvpb.json")!.content).e2e.command).toContain("pnpm e2e");
  });
});

describe("reproducible installs", () => {
  test("every code repo ships a lockfile and approves only esbuild's build script", () => {
    for (const layout of ["monorepo", "separate"] as const) {
      for (const [role, files] of Object.entries(renderTemplate(opts(layout)))) {
        if (role === "spec") continue;
        expect(paths(files), `${layout}:${role}`).toContain("pnpm-lock.yaml");
        const ws = find(files, "pnpm-workspace.yaml")!.content;
        expect(ws).toContain("esbuild: true");
        expect(ws.match(/: true/g)).toHaveLength(1);
      }
    }
  });

  test("does not pin packages that were published too recently to pass pnpm's release-age gate", () => {
    const web = JSON.parse(find(renderTemplate(opts("separate")).web, "package.json")!.content);
    expect(web.devDependencies["@axe-core/playwright"]).toBe("4.14.0");
  });
});

describe("rendering rules", () => {
  test("every placeholder is replaced, in both layouts", () => {
    for (const layout of ["monorepo", "separate"] as const) {
      for (const files of Object.values(renderTemplate(opts(layout)))) {
        for (const f of files) {
          // the only {{ }} allowed in output would be real code; templates never intend it
          expect(f.content, `${layout}:${f.path}`).not.toMatch(/\{\{(name|title|owner)\}\}/);
        }
      }
    }
  });

  test("package names and the app title use the product name", () => {
    const main = renderTemplate(opts("monorepo")).main!;
    expect(JSON.parse(find(main, "apps/api/package.json")!.content).name).toBe("@shop/api");
    expect(find(main, "apps/web/src/pages/Home.tsx")!.content).toContain("Team Shop</h1>");
    expect(find(main, "apps/web/index.html")!.content).toContain("<title>Team Shop</title>");
  });

  test("hostile titles cannot break out of JSX or string literals", () => {
    const cleaned = safeTitle('A"; process.exit(1); //<script>{x}', "fallback");
    expect(cleaned).not.toMatch(/["<>{}();/\\`$]/);
    expect(safeTitle("<>{}\"\\", "fallback")).toBe("fallback");
    const out = renderTemplate({ ...opts("monorepo"), title: 'x"</h1><script>' });
    const layout = out.main!.find((f) => f.path === "apps/web/index.html")!.content;
    expect(layout).not.toContain("<script>");
  });

  test("output is deterministic and sorted", () => {
    const a = renderTemplate(opts("monorepo")).main!;
    const b = renderTemplate(opts("monorepo")).main!;
    expect(a).toEqual(b);
    expect(paths(a)).toEqual([...paths(a)].sort((x, y) => x.localeCompare(y)));
  });

  test("rejects an unknown stack", () => {
    expect(() => renderTemplate({ ...opts("monorepo"), stack: "rails" })).toThrow(/Unknown stack/);
  });

  test("never ships credentials or tokens", () => {
    for (const files of Object.values(renderTemplate(opts("monorepo")))) {
      for (const f of files) expect(f.content).not.toMatch(/ghp_|gho_|github_pat_|BEGIN (RSA|PRIVATE)/);
    }
  });
});

describe("preview deploy files", () => {
  const main = renderTemplate(opts("monorepo")).main!;

  test("the monorepo ships the workflow, the infrastructure template and the Dockerfiles", () => {
    for (const p of [".github/workflows/preview.yml", "infra/preview.bicep", "apps/api/Dockerfile", "apps/web/Dockerfile", ".dockerignore"]) {
      expect(paths(main), p).toContain(p);
    }
  });

  test("the workflow signs in with OIDC and holds no secrets", () => {
    const wf = find(main, ".github/workflows/preview.yml")!.content;
    expect(wf).toContain("id-token: write");
    expect(wf).toContain("azure/login@v2");
    expect(wf).toContain("vars.AZURE_CLIENT_ID");
    expect(wf).not.toMatch(/secrets\./);
    expect(wf).not.toMatch(/client-secret|AZURE_CREDENTIALS/i);
    expect(wf).toContain("if: ${{ vars.AZURE_CLIENT_ID != '' }}"); // inert until the CLI has set the variables up
    expect(wf).toContain("name=shop"); // the product slug was substituted
  });

  test("the infrastructure needs no role assignments, so Contributor on the group is enough", () => {
    const bicep = find(main, "infra/preview.bicep")!.content;
    expect(bicep).not.toContain("roleAssignments");
    expect(bicep).toContain("@secure()");
  });

  test("the separate layout has no preview files (the preview supports the monorepo for now)", () => {
    const sep = renderTemplate(opts("separate"));
    for (const files of Object.values(sep)) {
      expect(paths(files).some((p) => p.includes("preview") || p.includes("Dockerfile"))).toBe(false);
    }
  });

  test("the web app is a Vite React app that proxies /api, and its image serves static files with nginx", () => {
    const cfg = find(main, "apps/web/vite.config.ts")!.content;
    expect(cfg).toContain("/api");
    expect(cfg).toContain("API_URL");
    expect(find(main, "apps/web/Dockerfile")!.content).toContain("nginx");
    expect(find(main, "apps/web/nginx.conf.template")!.content).toContain("proxy_pass ${API_URL}/");
    expect(paths(main).some((p) => p.includes("next.config"))).toBe(false);
    expect(find(main, "apps/web/package.json")!.content).not.toContain('"next"');
  });
});

describe("local run guide", () => {
  test("monorepo guide: start, check, reset, settings", () => {
    const g = localRunGuide({ stack: "react-node-postgres", layout: "monorepo", title: "Team Shop", dirs: { main: "shop" } });
    for (const needle of ["# Run Team Shop locally", "cd shop", "docker compose up -d --wait", "pnpm db:migrate", "http://localhost:3000", "pnpm e2e", "docker compose down -v", "`DATABASE_URL`"]) {
      expect(g).toContain(needle);
    }
  });

  test("separate guide: API first, then web, each in its folder", () => {
    const g = localRunGuide({ stack: "react-node-postgres", layout: "separate", title: "Team Shop", dirs: { api: "shop-api", web: "shop-web", spec: "shop-spec" } });
    expect(g).toContain("cd shop-api");
    expect(g).toContain("cd shop-web");
    expect(g.indexOf("Start the API")).toBeLessThan(g.indexOf("Start the web app"));
    expect(g).toContain("the API is mocked here");
  });

  test("rejects an unknown stack", () => {
    expect(() => localRunGuide({ stack: "rails", layout: "monorepo", title: "x", dirs: {} })).toThrow(/Unknown stack/);
  });
});

describe("static website stack", () => {
  const site = { stack: "react-static", layout: "monorepo" as Layout, name: "bakery", title: "Rosa Bakery", owner: "alice" };
  const out = renderTemplate(site);
  const main = out.main!;
  const web = () => renderTemplate(opts("separate")).web;

  test("renders one repo with the site, its checks and CI, and no API, database or sign-in", () => {
    expect(Object.keys(out)).toEqual(["main"]);
    for (const p of [
      "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "mvpb.json", "README.md", ".gitignore", ".github/workflows/ci.yml",
      "index.html", "vite.config.ts", "playwright.config.ts", "src/App.tsx", "src/pages/Home.tsx", "src/content/site.ts",
      "src/content/site.test.ts", "src/styles/tokens.css", "src/styles/site.css", "e2e/site.spec.ts",
    ]) {
      expect(paths(main), p).toContain(p);
    }
    for (const p of paths(main)) {
      expect(p, p).not.toMatch(/^apps\/|migrations|docker|Dockerfile|preview|infra\/|nginx|Login|Register|Dashboard|lib\/api|auth\.spec/);
    }
  });

  test("nothing in the site talks to an API or needs a database", () => {
    const all = main.filter((f) => !f.path.endsWith(".yaml")).map((f) => f.content).join("\n");
    expect(all).not.toContain("/api");
    expect(all).not.toMatch(/DATABASE_URL|postgres|credentials: "include"/i);
    expect(find(main, "vite.config.ts")!.content).not.toContain("proxy");
    expect(find(main, "src/App.tsx")!.content).not.toMatch(/Login|Register|Dashboard/);
  });

  test("mvpb.json measures lint, typecheck, unit and e2e with report paths, and needs no services", () => {
    const cfg = JSON.parse(find(main, "mvpb.json")!.content);
    expect(cfg).toMatchObject({ version: 1, install: expect.any(String), lint: expect.any(String), typecheck: expect.any(String) });
    expect(cfg.services).toBeUndefined();
    expect(cfg.migrate).toBeUndefined();
    expect(cfg.env).toBeUndefined();
    expect(cfg.unit.reports[0].path).toBe(".mvpb-results/unit.json");
    expect(cfg.e2e.reports[0].format).toBe("playwright-json");
    expect(find(main, ".github/workflows/ci.yml")!.content).not.toContain("postgres");
  });

  test("uses the same dependencies as the web app, so the shared lockfile fits", () => {
    const stat = JSON.parse(find(main, "package.json")!.content);
    const sep = JSON.parse(find(web(), "package.json")!.content);
    expect(stat.dependencies).toEqual(sep.dependencies);
    expect(stat.devDependencies).toEqual(sep.devDependencies);
    expect(stat.name).toBe("bakery");
    expect(find(main, "pnpm-lock.yaml")!.content).toBe(find(web(), "pnpm-lock.yaml")!.content);
  });

  test("the title is filled in and the site is a single repo only", () => {
    expect(find(main, "index.html")!.content).toContain("<title>Rosa Bakery</title>");
    expect(find(main, "src/content/site.ts")!.content).toContain('name: "Rosa Bakery"');
    for (const f of main) expect(f.content, f.path).not.toMatch(/\{\{(name|title|owner)\}\}/);
    expect(() => renderTemplate({ ...site, layout: "separate" })).toThrow(/single repo/);
  });

  test("run guide and finish message tell the user to build and publish dist/, with no database steps", () => {
    const g = localRunGuide({ stack: "react-static", layout: "monorepo", title: "Rosa Bakery", dirs: { main: "bakery" } });
    for (const needle of ["# Run Rosa Bakery locally", "cd bakery", "pnpm dev", "pnpm build", "dist/", "pnpm e2e"]) expect(g).toContain(needle);
    expect(g).not.toMatch(/docker|DATABASE_URL|db:migrate/);
    const m = finishMessage({ stack: "react-static", layout: "monorepo", title: "Rosa Bakery", dirs: { main: "bakery" } });
    expect(m).toContain("pnpm dev");
    expect(m).not.toMatch(/docker|db:migrate|create an account/);
  });
});

describe("Django stack", () => {
  const dj = { stack: "react-django-postgres", name: "shop", title: "Team Shop", owner: "alice" };
  const mono = renderTemplate({ ...dj, layout: "monorepo" }).main!;
  const sep = renderTemplate({ ...dj, layout: "separate" });

  test("monorepo: the shared React web app plus a Django API, and nothing from the Express API", () => {
    for (const p of [
      "package.json", "pnpm-workspace.yaml", "mvpb.json", "docker-compose.yml", "README.md", ".gitignore", ".dockerignore",
      ".github/workflows/ci.yml", ".github/workflows/preview.yml", "infra/preview.bicep", "docker/initdb.sql", "pnpm-lock.yaml",
      "apps/api/manage.py", "apps/api/config/settings.py", "apps/api/accounts/views.py", "apps/api/accounts/migrations/0001_initial.py",
      "apps/api/tests/test_auth.py", "apps/api/requirements.txt", "apps/api/requirements-dev.txt", "apps/api/pyproject.toml",
      "apps/api/.gitignore", "apps/api/Dockerfile",
      "apps/web/src/pages/Home.tsx", "apps/web/e2e/auth.spec.ts", "apps/web/Dockerfile", "apps/web/nginx.conf.template",
    ]) {
      expect(paths(mono), p).toContain(p);
    }
    expect(paths(mono)).not.toContain("turbo.json");
    expect(paths(mono).some((p) => p.startsWith("apps/api/src/") || p.endsWith("001_init.sql"))).toBe(false);
  });

  test("e2e starts Django (migrate, then runserver) instead of the Node API", () => {
    const cfg = find(mono, "apps/web/playwright.config.ts")!.content;
    expect(cfg).toContain("manage.py runserver");
    expect(cfg).not.toContain("pnpm --dir ../api");
  });

  test("mvpb.json measures pytest (junit-xml) and vitest, and the Python tools are pinned", () => {
    const cfg = JSON.parse(find(mono, "mvpb.json")!.content);
    expect(cfg.install).toContain("pip install -r apps/api/requirements-dev.txt");
    expect(cfg.migrate).toBe("pnpm db:migrate");
    expect(cfg.unit.reports).toEqual([
      { format: "junit-xml", path: "apps/api/.mvpb-results/unit.xml" },
      { format: "vitest-json", path: "apps/web/.mvpb-results/unit.json" },
    ]);
    for (const l of find(mono, "apps/api/requirements.txt")!.content.trim().split("\n")) expect(l).toMatch(/==\d/);
  });

  test("separate: spec, web (API mocked) and a self-contained Django api repo", () => {
    expect(Object.keys(sep).sort()).toEqual(["api", "spec", "web"]);
    expect(paths(sep.api)).toContain("manage.py");
    expect(paths(sep.api)).toContain("accounts/migrations/0001_initial.py");
    expect(paths(sep.api)).toContain("mvpb.json");
    expect(paths(sep.api)).toContain(".github/workflows/ci.yml");
    expect(paths(sep.api)).toContain(".gitignore");
    expect(paths(sep.api)).not.toContain("pnpm-lock.yaml");
    expect(find(sep.web, "e2e/support.ts")!.content).toContain("page.route");
    const cfg = JSON.parse(find(sep.api, "mvpb.json")!.content);
    expect(cfg.unit.reports[0].format).toBe("junit-xml");
  });

  test("names are filled in and no placeholders are left", () => {
    expect(find(mono, "apps/api/pyproject.toml")!.content).toContain('name = "shop-api"');
    expect(find(mono, "package.json")!.content).toContain('"name": "shop"');
    for (const f of [...mono, ...sep.api!, ...sep.web!, ...sep.spec!]) expect(f.content, f.path).not.toMatch(/\{\{(name|title|owner)\}\}/);
  });

  test("the API contract matches the Express stack so the web app works with either", () => {
    const views = find(mono, "apps/api/accounts/views.py")!.content;
    const urls = find(mono, "apps/api/accounts/urls.py")!.content;
    for (const route of ["health", "auth/register", "auth/login", "auth/logout", "me"]) expect(urls).toContain(`"${route}"`);
    for (const msg of ["Wrong email or password.", "Not signed in.", "An account with that email already exists."]) expect(views).toContain(msg);
  });

  test("run guide and finish message use Python tooling for the API", () => {
    const g = localRunGuide({ stack: dj.stack, layout: "monorepo", title: "Team Shop", dirs: { main: "shop" } });
    for (const needle of ["python -m venv", "requirements-dev.txt", "manage.py runserver", "docker compose up", "SECRET_KEY"]) expect(g).toContain(needle);
    expect(g).not.toContain("--filter ./apps/api");
    const sepGuide = localRunGuide({ stack: dj.stack, layout: "separate", title: "Team Shop", dirs: { api: "shop-api", web: "shop-web" } });
    expect(sepGuide).toContain("cd shop-api");
    expect(sepGuide).toContain("python manage.py migrate");
    const m = finishMessage({ stack: dj.stack, layout: "monorepo", title: "Team Shop", dirs: { main: "shop" } });
    expect(m).toContain("manage.py runserver");
    expect(m).toContain("create an account");
  });
});

describe("bootstrap and the technology-neutral run guide", () => {
  const tech = { frontend: "vue", backend: "go", database: "mysql" };

  test("every repo starts with only a README and a .gitignore, naming the chosen technology", () => {
    const mono = bootstrapRepos({ tech, layout: "monorepo", name: "shop", title: "Team Shop", owner: "alice" });
    expect(Object.keys(mono)).toEqual(["main"]);
    expect(mono.main!.map((f) => f.path).sort()).toEqual([".gitignore", "README.md"]);
    const readme = mono.main!.find((f) => f.path === "README.md")!.content;
    expect(readme).toContain("Frontend: vue");
    expect(readme).toContain("Backend: go");
    expect(readme).toContain("Database: mysql");
    const sep = bootstrapRepos({ tech, layout: "separate", name: "shop", title: "Team Shop", owner: "alice" });
    expect(Object.keys(sep).sort()).toEqual(["api", "spec", "web"]);
  });

  test("no backend is described as no API and no database", () => {
    const out = bootstrapRepos({ tech: { frontend: "react", backend: "none", database: "none" }, layout: "monorepo", name: "x", title: "X", owner: "a" });
    expect(out.main!.find((f) => f.path === "README.md")!.content).toContain("Backend: none (no API, no server code)");
  });

  test("the run guide is built from the commands the repo declares, whatever the stack", () => {
    const g = genericRunGuide({
      tech,
      layout: "monorepo",
      title: "Team Shop",
      repos: [{ dir: "shop", services: "docker compose up -d --wait", install: "go mod download", migrate: "make migrate", lint: "golangci-lint run", typecheck: "go vet ./...", unit: "go test ./...", e2e: "npx playwright test", env: { DB_URL: "mysql://localhost/app_test" } }],
    });
    for (const needle of ["# Run Team Shop locally", "Backend: go", "cd shop", "go mod download", "make migrate", "go vet ./...", "go test ./...", "npx playwright test", "`DB_URL`"]) {
      expect(g, needle).toContain(needle);
    }
    expect(g).not.toContain("pnpm");
    const m = genericFinishMessage({ tech, layout: "monorepo", title: "Team Shop", repos: [{ dir: "shop", install: "go mod download" }] });
    expect(m).toContain("The project is done.");
    expect(m.trim().endsWith("Thank you from MVP Builder.")).toBe(true);
  });
});
