import { describe, expect, test } from "vitest";
import {
  detectExtras,
  detectTech,
  extrasConflicts,
  parseExtras,
  resolveExtras,
  resolveTech,
  nextSetup,
  openspecDirFor,
  parseExistingRepos,
  repoNames,
  repoRoles,
  slugify,
  validateSetupAnswer,
  type SetupAnswers,
  type SetupFacts,
} from "../src/index.js";

const facts = (over: Partial<SetupFacts> = {}): SetupFacts => ({
  productName: "Team Task Tracker",
  signedIn: true,
  owners: [
    { login: "alice", type: "user", canCreateRepo: true, canCreateBoard: true },
    { login: "acme", type: "org", canCreateRepo: true, canCreateBoard: true },
    { login: "locked", type: "org", canCreateRepo: false, canCreateBoard: false },
  ],
  ...over,
});

/** Accept every default, as `mvpb setup defaults` does. */
function acceptDefaults(f: SetupFacts, start: SetupAnswers = {}): SetupAnswers {
  const a = { ...start };
  for (let i = 0; i < 20; i++) {
    const n = nextSetup(a, f);
    if (n.kind !== "question") return a;
    expect(validateSetupAnswer(n.question.key, n.question.default, a, f)).toBeUndefined();
    a[n.question.key] = n.question.default;
  }
  throw new Error("did not terminate");
}

describe("setup questions", () => {
  test("accepting every default works and yields a monorepo on the user's account", () => {
    const a = acceptDefaults(facts());
    expect(a).toEqual({
      platform: "github",
      name: "team-task-tracker",
      owner: "alice",
      repoMode: "create-new",
      layout: "monorepo",
      frontend: "react",
      backend: "node-express",
      database: "postgres",
      orm: "none",
      ui: "none",
      styling: "none",
      state: "none",
      auth: "none",
      scale: "small",
      tenancy: "single",
      compliance: "none",
      cloud: "azure",
      board: "yes",
    });
    expect(nextSetup(a, facts()).kind).toBe("ready");
  });

  test("order follows the spec: platform, sign-in, project and repo, layout, frontend, backend, database", () => {
    const f = facts();
    const keys: string[] = [];
    const a: SetupAnswers = {};
    for (;;) {
      const n = nextSetup(a, f);
      if (n.kind !== "question") break;
      keys.push(n.question.key);
      a[n.question.key] = n.question.default;
    }
    expect(keys).toEqual(["platform", "name", "owner", "repoMode", "layout", "frontend", "backend", "database", "orm", "ui", "styling", "state", "auth", "scale", "tenancy", "compliance", "cloud", "board"]);
  });

  test("Azure DevOps is listed but cannot be chosen yet", () => {
    const n = nextSetup({}, facts());
    if (n.kind !== "question") throw new Error("expected a question");
    expect(n.question.options!.find((o) => o.value === "azure-devops")!.disabledReason).toMatch(/Coming/);
    expect(validateSetupAnswer("platform", "azure-devops", {}, facts())).toMatch(/Coming/);
  });

  test("not signed in blocks with the action to take", () => {
    const n = nextSetup({ platform: "github" }, facts({ signedIn: false, owners: [] }));
    expect(n).toMatchObject({ kind: "blocked", action: expect.stringContaining("mvpb login github") });
  });

  test("only offers what will work: a locked org defaults to existing repos and no board", () => {
    const a = acceptDefaults(facts(), { platform: "github", name: "x", owner: "locked" });
    expect(a.repoMode).toBe("use-existing");
    expect(a.board).toBe("no");
    expect(validateSetupAnswer("repoMode", "create-new", { platform: "github", name: "x", owner: "locked" }, facts())).toMatch(/cannot create/);
    expect(validateSetupAnswer("board", "yes", { ...a, board: undefined }, facts())).toMatch(/Cannot create a project/);
  });

  test("existing repos are asked per role, with derived defaults", () => {
    const a = acceptDefaults(facts(), { platform: "github", name: "shop", owner: "locked", layout: "separate" });
    expect(a.existingRepos).toBe("spec=shop-spec,web=shop-web,api=shop-api");
  });

  test("validates names, options and out-of-order answers", () => {
    const f = facts();
    expect(validateSetupAnswer("name", "Bad Name!", { platform: "github" }, f)).toMatch(/lowercase/);
    expect(validateSetupAnswer("name", "good-name", { platform: "github" }, f)).toBeUndefined();
    expect(validateSetupAnswer("owner", "nobody", { platform: "github", name: "x" }, f)).toMatch(/Choose one of/);
    expect(validateSetupAnswer("layout", "monorepo", { platform: "github" }, f)).toMatch(/Not asking layout yet/);
  });
});

describe("technology choice", () => {
  const base: SetupAnswers = { platform: "github", name: "x", owner: "alice", repoMode: "create-new", layout: "monorepo" };

  test("technology named in the requirement is detected", () => {
    expect(detectTech("A task tracker built with Django and MongoDB, with a Vue frontend")).toEqual({
      frontend: "vue",
      backend: "django",
      database: "mongodb",
    });
    expect(detectTech("Use Spring Boot, MySQL and Angular")).toEqual({ frontend: "angular", backend: "spring", database: "mysql" });
    expect(detectTech("An API in FastAPI backed by PostgreSQL")).toEqual({ backend: "fastapi", database: "postgres" });
    expect(detectTech("Next.js storefront with Laravel and SQLite")).toEqual({ frontend: "nextjs", backend: "laravel", database: "sqlite" });
  });

  test("nothing is guessed when the requirement names no technology", () => {
    for (const text of ["A team task tracker where users sign in and manage tasks", "Build an app", "An online shop with checkout"]) {
      expect(detectTech(text), text).toEqual({});
    }
  });

  test("a static or brochure site, or 'no backend', means no backend and no database", () => {
    for (const text of ["Build me a static website for my bakery", "I need a landing page for our new app", "A portfolio website, no backend needed", "Create a one-page site with a contact link"]) {
      expect(detectTech(text), text).toMatchObject({ backend: "none", database: "none" });
    }
    expect(detectTech("A landing page with user accounts and a database of leads")).toEqual({});
    expect(detectTech("A static site in Vue")).toEqual({ frontend: "vue", backend: "none", database: "none" });
  });

  test("named technology is used without asking; only the rest is asked", () => {
    const f = facts({ detected: { backend: "django", database: "postgres" } });
    const n = nextSetup(base, f);
    if (n.kind !== "question") throw new Error("expected a question");
    expect(n.question.key).toBe("frontend");
    const a = acceptDefaults(f, base);
    expect(a.frontend).toBe("react");
    expect(a.backend).toBeUndefined(); // used from the requirement, not asked
    expect(resolveTech(a, f)).toEqual({ frontend: "react", backend: "django", database: "postgres" });
    expect(nextSetup(a, f).kind).toBe("ready");
  });

  test("with nothing named, each of the three is asked, with a default and an 'other' option", () => {
    const f = facts();
    const asked: string[] = [];
    const a: SetupAnswers = { ...base };
    for (;;) {
      const n = nextSetup(a, f);
      if (n.kind !== "question" || n.question.key === "orm" || n.question.key === "board") break;
      asked.push(n.question.key);
      expect(n.question.options!.at(-1)!.value).toBe("other");
      a[n.question.key] = n.question.default;
    }
    expect(asked).toEqual(["frontend", "backend", "database"]);
  });

  test("any technology can be typed in, within reason", () => {
    const f = facts();
    expect(validateSetupAnswer("frontend", "Qwik", base, f)).toBeUndefined();
    expect(validateSetupAnswer("frontend", "other", base, f)).toMatch(/Type the technology/);
    expect(validateSetupAnswer("frontend", "x", base, f)).toMatch(/2 to 60/);
    expect(validateSetupAnswer("frontend", "rm -rf; $(x)", base, f)).toMatch(/2 to 60/);
    expect(validateSetupAnswer("backend", "Elixir Phoenix", { ...base, frontend: "react" }, f)).toBeUndefined();
    expect(validateSetupAnswer("database", "Cassandra", { ...base, frontend: "react", backend: "go" }, f)).toBeUndefined();
  });

  test("no backend means no database question", () => {
    const f = facts();
    const a: SetupAnswers = { ...base, frontend: "svelte", backend: "none" };
    expect(resolveTech(a, f)).toEqual({ frontend: "svelte", backend: "none", database: "none" });
    // an ORM and auth need a backend, so a static site is asked about its UI library first
    expect(nextSetup(a, f)).toMatchObject({ kind: "question", question: { key: "ui" } });
    const asked: string[] = [];
    const b: SetupAnswers = { ...a };
    for (;;) {
      const n = nextSetup(b, f);
      if (n.kind !== "question" || n.question.key === "board") break;
      asked.push(n.question.key);
      b[n.question.key] = n.question.default;
    }
    expect(asked).toEqual(["ui", "styling", "state", "cloud"]); // a static site has no users' data: only the cloud is asked
  });

  test("a site with no backend is one repo: with separate repos it cannot be chosen", () => {
    const f = facts();
    const sep = { ...base, layout: "separate", frontend: "react" };
    expect(validateSetupAnswer("backend", "none", sep, f)).toMatch(/one repo/);
    expect(validateSetupAnswer("backend", "go", sep, f)).toBeUndefined();
    expect(validateSetupAnswer("backend", "none", { ...base, frontend: "react" }, f)).toBeUndefined();
    // a requirement that says "no backend" is not applied to separate repos; the user is asked
    const n = nextSetup(sep, facts({ detected: { backend: "none", database: "none" } }));
    expect(n).toMatchObject({ kind: "question", question: { key: "backend" } });
  });

  test("answers the user gave win over the requirement", () => {
    expect(resolveTech({ ...base, backend: "go" }, facts({ detected: { backend: "django" } })).backend).toBe("go");
  });
});

describe("repo layout helpers", () => {
  test("names and roles for both layouts", () => {
    expect(repoRoles("monorepo")).toEqual(["main"]);
    expect(repoRoles("separate")).toEqual(["spec", "web", "api"]);
    expect(repoNames("shop", "monorepo")).toEqual({ main: "shop" });
    expect(repoNames("shop", "separate")).toEqual({ spec: "shop-spec", web: "shop-web", api: "shop-api" });
  });

  test("openspec lives at the root of the monorepo, or in the spec repo", () => {
    expect(openspecDirFor("shop", "monorepo")).toBe("shop/openspec");
    expect(openspecDirFor("shop", "separate")).toBe("shop-spec/openspec");
  });

  test("existing repo mapping must cover every role", () => {
    expect(parseExistingRepos("main=foo", "monorepo").repos).toEqual({ main: "foo" });
    expect(parseExistingRepos("spec=a,web=b", "separate").error).toMatch(/Missing: api/);
    expect(parseExistingRepos("oops", "monorepo").error).toMatch(/main=/);
  });

  test("slugify makes safe repo names", () => {
    expect(slugify("Team Task Tracker!")).toBe("team-task-tracker");
    expect(slugify("  ")).toBe("my-mvp");
    expect(slugify("a".repeat(80)).length).toBeLessThanOrEqual(39);
  });
});

describe("technology choice: a static ask with separate repos", () => {
  test("the database is asked again once the user picks a backend", () => {
    const f = facts({ detected: { backend: "none", database: "none" } });
    const a: SetupAnswers = { platform: "github", name: "x", owner: "alice", repoMode: "create-new", layout: "separate", frontend: "react", backend: "go" };
    expect(resolveTech(a, f)).toEqual({ frontend: "react", backend: "go" });
    expect(nextSetup(a, f)).toMatchObject({ kind: "question", question: { key: "database" } });
  });
});

describe("extra technology (ORM, UI library, ...)", () => {
  const base: SetupAnswers = { platform: "github", name: "x", owner: "alice", repoMode: "create-new", layout: "monorepo", frontend: "react", backend: "node-express", database: "postgres" };

  test("extras named in the requirement are detected", () => {
    expect(detectExtras("Use Prisma for the ORM and MUI for the UI, styled with Tailwind")).toEqual(["prisma", "mui", "tailwind"]);
    expect(detectExtras("Material UI with Redux Toolkit and Auth0")).toEqual(["mui", "redux", "auth0"]);
    expect(detectExtras("A task tracker")).toEqual([]);
  });

  test("each category is its own question; a category the requirement names is not asked", () => {
    const f = facts({ detectedExtras: ["prisma", "mui"] });
    const asked: string[] = [];
    const a: SetupAnswers = { ...base };
    for (;;) {
      const n = nextSetup(a, f);
      if (n.kind !== "question" || n.question.key === "board") break;
      asked.push(n.question.key);
      a[n.question.key] = n.question.default;
    }
    expect(asked).toEqual(["styling", "state", "auth", "scale", "tenancy", "compliance", "cloud"]); // orm and ui came from the requirement
    expect(resolveExtras(a, f)).toEqual(["prisma", "mui"]);
  });

  test("the options offered fit the chosen technology, with none and something else", () => {
    const n = nextSetup(base, facts());
    if (n.kind !== "question") throw new Error("expected a question");
    expect(n.question).toMatchObject({ key: "orm", default: "none" });
    const values = n.question.options!.map((o) => o.value);
    expect(values).toContain("prisma");
    expect(values).not.toContain("sqlalchemy"); // Python only
    expect(values).not.toContain("mongoose"); // needs MongoDB
    expect(values[0]).toBe("none");
    expect(values.at(-1)).toBe("other");
    const ui = nextSetup({ ...base, orm: "none" }, facts());
    if (ui.kind !== "question") throw new Error("expected a question");
    expect(ui.question.options!.map((o) => o.value)).toEqual(expect.arrayContaining(["mui", "antd"]));
    expect(ui.question.options!.map((o) => o.value)).not.toContain("vuetify");
  });

  test("answers are per category; typed names are kept as typed, several can be listed", () => {
    expect(parseExtras("Prisma, material ui, Zod")).toEqual({ extras: ["prisma", "mui", "Zod"] });
    expect(parseExtras("none")).toEqual({ extras: [] });
    expect(parseExtras("rm -rf; $(x)").error).toMatch(/not a usable name/);
    expect(validateSetupAnswer("orm", "Prisma", base, facts())).toBeUndefined();
    expect(validateSetupAnswer("orm", "MikroORM", base, facts())).toBeUndefined();
    expect(validateSetupAnswer("orm", "other", base, facts())).toMatch(/Type the name/);
    const a = { ...base, orm: "prisma", ui: "none", styling: "tailwind, Sass", state: "Zustand", auth: "none" };
    expect(resolveExtras(a, facts())).toEqual(["prisma", "tailwind", "sass", "zustand"]);
  });

  test("a library answered under the wrong question is refused", () => {
    expect(validateSetupAnswer("ui", "prisma", { ...base, orm: "none" }, facts())).toMatch(/belongs to another question/);
  });

  test("a known extra that cannot work with the chosen technology is refused with the reason", () => {
    expect(extrasConflicts({ frontend: "vue", backend: "django", database: "postgres" }, ["prisma", "mui", "pinia"])).toEqual([
      expect.stringContaining('Prisma (ORM) does not work with backend "django"'),
      expect.stringContaining('MUI (Material UI) does not work with frontend "vue"'),
    ]);
    expect(validateSetupAnswer("orm", "prisma", { ...base, backend: "django" }, facts())).toMatch(/does not work with backend/);
    expect(validateSetupAnswer("orm", "mongoose", base, facts())).toMatch(/does not work with database "postgres"/);
    // custom names never conflict
    expect(extrasConflicts({ frontend: "vue", backend: "go", database: "mysql" }, ["SomeNewLib"])).toEqual([]);
  });
});
