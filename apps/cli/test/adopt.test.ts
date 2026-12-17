import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { adoptTarget, importExisting, validateAdopt } from "../src/adopt.js";

function ws(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "mvpb-adopt-"));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}

describe("adopt", () => {
  test("validateAdopt accepts workspace folders and rejects others", () => {
    const root = ws({ "web/a.ts": "x" });
    expect(validateAdopt(root, ["web", "."])).toEqual(["web", "."]);
    expect(() => validateAdopt(root, ["nope"])).toThrow(/not a folder/);
    expect(() => validateAdopt(root, [".."])).toThrow(/outside/);
  });

  test("the workspace folder itself goes into the one repo, minus secrets, git, dependencies and agent files", () => {
    const root = ws({
      "package.json": "{}", "src/a.ts": "a", ".env": "SECRET=1", ".env.example": "X=", ".git/config": "g",
      "node_modules/x/i.js": "n", ".mvpb/state.json": "{}", "CLAUDE.md": "c", "app/key.pem": "k", "repo/old.txt": "o",
    });
    mkdirSync(join(root, "repo"), { recursive: true });
    const n = importExisting({ root, adopt: ["."], roles: ["main"], repoDirs: { main: "repo" } });
    expect(n).toBe(3);
    expect(readFileSync(join(root, "repo/src/a.ts"), "utf8")).toBe("a");
    for (const no of [".env", ".git", "node_modules", ".mvpb", "CLAUDE.md", "app/key.pem"]) expect(existsSync(join(root, "repo", no))).toBe(false);
    expect(existsSync(join(root, "repo/.env.example"))).toBe(true);
    expect(existsSync(join(root, "repo/repo"))).toBe(false);
  });

  test("files already in the repo win", () => {
    const root = ws({ "a.txt": "mine", "repo/a.txt": "theirs" });
    importExisting({ root, adopt: ["."], roles: ["main"], repoDirs: { main: "repo" } });
    expect(readFileSync(join(root, "repo/a.txt"), "utf8")).toBe("theirs");
  });

  test("separate repos: web and api folders become repo roots, others go to spec under their name", () => {
    expect(adoptTarget("frontend", ["spec", "web", "api"])).toBe("web");
    expect(adoptTarget("server", ["spec", "web", "api"])).toBe("api");
    expect(adoptTarget("docs", ["spec", "web", "api"])).toBe("spec");
    const root = ws({ "frontend/index.ts": "w", "backend/main.ts": "a", "docs/x.md": "d" });
    importExisting({ root, adopt: ["frontend", "backend", "docs"], roles: ["spec", "web", "api"], repoDirs: { spec: "s", web: "w", api: "a" } });
    expect(existsSync(join(root, "w/index.ts"))).toBe(true);
    expect(existsSync(join(root, "a/main.ts"))).toBe(true);
    expect(existsSync(join(root, "s/docs/x.md"))).toBe(true);
  });

  test("one repo, several folders: each keeps its folder name", () => {
    const root = ws({ "web/i.ts": "w", "api/m.ts": "a" });
    importExisting({ root, adopt: ["web", "api"], roles: ["main"], repoDirs: { main: "app" } });
    expect(existsSync(join(root, "app/web/i.ts"))).toBe(true);
    expect(existsSync(join(root, "app/api/m.ts"))).toBe(true);
  });
});
