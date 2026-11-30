import { describe, expect, test } from "vitest";
import {
  detectStack,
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
      stack: "react-node-postgres",
      board: "yes",
    });
    expect(nextSetup(a, facts()).kind).toBe("ready");
  });

  test("order follows the spec: platform, sign-in, project and repo, layout, stack", () => {
    const f = facts();
    const keys: string[] = [];
    const a: SetupAnswers = {};
    for (;;) {
      const n = nextSetup(a, f);
      if (n.kind !== "question") break;
      keys.push(n.question.key);
      a[n.question.key] = n.question.default;
    }
    expect(keys).toEqual(["platform", "name", "owner", "repoMode", "layout", "stack", "board"]);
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

describe("stacks", () => {
  test("a clear ask for a static website or landing page picks the static stack", () => {
    for (const text of [
      "Build me a static website for my bakery",
      "I need a landing page for our new app",
      "A portfolio website, no backend needed",
      "Create a one-page site with a contact link",
    ]) {
      expect(detectStack(text), text).toBe("react-static");
    }
  });

  test("naming Django or Python picks the Django stack; a static ask still wins", () => {
    for (const text of ["A task tracker built with Django", "Use Python for the backend of a booking app"]) {
      expect(detectStack(text), text).toBe("react-django-postgres");
    }
    expect(detectStack("A static landing page, no backend, I know Python")).toBe("react-static");
  });

  test("anything needing accounts, data or an API stays full-stack", () => {
    for (const text of [
      "A team task tracker where users sign in and manage tasks",
      "An online shop with checkout and an admin dashboard",
      "A landing page with user accounts and a database of leads",
      "Build an app",
    ]) {
      expect(detectStack(text), text).toBe("react-node-postgres");
    }
  });

  test("the question suggests the detected stack and still offers both", () => {
    const f = facts({ suggestedStack: "react-static" });
    const n = nextSetup({ platform: "github", name: "x", owner: "alice", repoMode: "create-new", layout: "monorepo" }, f);
    if (n.kind !== "question") throw new Error("expected a question");
    expect(n.question.key).toBe("stack");
    expect(n.question.default).toBe("react-static");
    expect(n.question.options!.map((o) => o.value)).toEqual(["react-node-postgres", "react-django-postgres", "react-static"]);
    expect(acceptDefaults(f).stack).toBe("react-static");
  });

  test("a static website is one repo: with separate repos it cannot be chosen and the default falls back", () => {
    const base: SetupAnswers = { platform: "github", name: "x", owner: "alice", repoMode: "create-new" };
    const f = facts({ suggestedStack: "react-static" });
    expect(validateSetupAnswer("stack", "react-static", { ...base, layout: "separate" }, f)).toMatch(/one repo/);
    expect(validateSetupAnswer("stack", "react-node-postgres", { ...base, layout: "separate" }, f)).toBeUndefined();
    expect(validateSetupAnswer("stack", "react-static", { ...base, layout: "monorepo" }, f)).toBeUndefined();
    const a = acceptDefaults(f, { ...base, layout: "separate" });
    expect(a.stack).toBe("react-node-postgres");
  });

  test("an unknown suggested stack falls back to the default", () => {
    const n = nextSetup({ platform: "github", name: "x", owner: "alice", repoMode: "create-new", layout: "monorepo" }, facts({ suggestedStack: "rails" }));
    if (n.kind !== "question") throw new Error("expected a question");
    expect(n.question.default).toBe("react-node-postgres");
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
