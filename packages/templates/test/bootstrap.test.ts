import { describe, expect, test } from "vitest";
import { bootstrapRepos, genericFinishMessage, genericRunGuide } from "../src/index.js";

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
