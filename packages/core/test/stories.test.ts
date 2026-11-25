import { describe, expect, test } from "vitest";
import { ProductSpec, parseStories } from "../src/index.js";

const spec = ProductSpec.parse({
  name: "T",
  summary: "s",
  roles: [{ name: "member", description: "" }],
  entities: [{ name: "Task", description: "" }],
  pages: [{ name: "Board", description: "", roles: [] }],
  journeys: [{ name: "j", steps: ["a"] }],
  requirements: [
    { id: "R1", text: "a", priority: "must" },
    { id: "R2", text: "b", priority: "should" },
  ],
});

const story = (over: Record<string, unknown> = {}) => ({
  key: "w0-scaffold",
  title: "Scaffold",
  acceptance: ["App builds"],
  dependsOn: [],
  repos: ["main"],
  points: 3,
  wave: 0,
  requirements: [],
  ...over,
});

const good = [
  story(),
  story({ key: "w1-tasks", title: "Tasks", dependsOn: ["w0-scaffold"], wave: 1, requirements: ["R1"] }),
  story({ key: "w1-invites", title: "Invites", dependsOn: ["w0-scaffold"], wave: 1, requirements: ["R2"] }),
];
const parse = (stories: unknown[], layout = "monorepo") => parseStories(JSON.stringify({ stories }), spec, layout);

describe("parseStories", () => {
  test("accepts a well-formed plan and returns the planned stories", () => {
    const r = parse(good);
    expect(r.errors).toEqual([]);
    expect(r.planned).toHaveLength(3);
  });

  test("planner output must use temporary keys, not CLI IDs, and keys must be unique", () => {
    expect(parse([...good, story({ key: "S-001" })]).errors.join()).toContain("looks like a CLI ID");
    expect(parse([...good, story()]).errors.join()).toContain("duplicate story key w0-scaffold");
  });

  test("every requirement needs a story; unknown requirements are rejected", () => {
    expect(parse(good.slice(0, 2)).errors).toEqual(["requirement R2 is not covered by any story"]);
    expect(parse([...good, story({ key: "x", requirements: ["R9"] })]).errors.join()).toContain("unknown requirement R9");
  });

  test("wave 0 must exist; dependencies must be known and not point forward", () => {
    expect(parse(good.slice(1)).errors.join()).toContain("no wave 0 story");
    expect(parse([...good, story({ key: "y", wave: 1, dependsOn: ["nope"] })]).errors.join()).toContain("unknown story nope");
    expect(parse([story({ key: "a", dependsOn: ["b"] }), story({ key: "b", wave: 1 }), ...good.slice(1)]).errors.join()).toContain("later wave");
    expect(parse([...good, story({ key: "z", wave: 1, dependsOn: ["z"] })]).errors.join()).toContain("depends on itself");
  });

  test("stories need tasks, a valid size, and repos that exist in the layout", () => {
    expect(parse([...good, story({ key: "e", acceptance: [] })]).errors.join()).toContain("acceptance criterion");
    expect(parse([...good, story({ key: "big", points: 21 })]).errors.join()).toContain("points must be 1 to 13");
    expect(parse([...good, story({ key: "r", repos: ["web"] })]).errors.join()).toContain('repo "web" is not valid for the monorepo layout');
    expect(parse([story({ repos: ["web", "api"] }), ...good.slice(1).map((s) => ({ ...s, repos: ["api"] }))], "separate").errors).toEqual([]);
    expect(parse([...good, story({ key: "n", repos: [] })]).errors.join()).toContain("at least one repo");
  });

  test("bad JSON and bad shapes give readable errors", () => {
    expect(parseStories("{", spec, "monorepo").errors).toEqual(["stories.json is not valid JSON"]);
    expect(parseStories("{}", spec, "monorepo").errors.join()).toContain("stories");
  });
});
