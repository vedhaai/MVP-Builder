import { describe, expect, test } from "vitest";
import type { Provider, TokenStore } from "@mvpb/providers-core";
import { preflight } from "../src/preflight.js";

const memStore = (token?: string): TokenStore & { t?: string } => {
  const s: TokenStore & { t?: string } = {
    t: token,
    get: async () => s.t,
    set: async (_a, v) => void (s.t = v),
    delete: async () => void (s.t = undefined),
  };
  return s;
};
const providerFor = (fail?: string) => (() => ({ currentUser: async () => { if (fail) throw new Error(fail); return { login: "me", type: "user" }; } }) as unknown as Provider);

const base = (over: Partial<Parameters<typeof preflight>[0]> = {}) => {
  const out: string[] = [];
  return { out, d: { store: memStore("tok"), providerFor: providerFor(), signIn: async () => true, out: (l: string) => void out.push(l), hasGit: () => true, agent: "claude", login: true, ...over } };
};

describe("preflight: ask for everything once, at the start", () => {
  test("all present: no problems and says only two approvals remain", async () => {
    const { d, out } = base();
    expect(await preflight(d)).toEqual([]);
    expect(out.join("\n")).toContain("signed in as me");
    expect(out.join("\n")).toContain("approve the plan and approve the design");
  });
  test("not signed in to GitHub: signs in right then, and carries on", async () => {
    const store = memStore();
    let asked = 0;
    const { d } = base({ store, signIn: async () => { asked++; await store.set("github", "new"); return true; } });
    expect(await preflight(d)).toEqual([]);
    expect(asked).toBe(1);
  });
  test("sign-in that does not finish stops the run before any spend", async () => {
    const { d } = base({ store: memStore(), signIn: async () => false });
    expect((await preflight(d))[0]).toContain("GitHub sign-in did not finish");
  });
  test("a revoked token asks for a new sign-in; a network hiccup does not", async () => {
    let asked = 0;
    const store = memStore("old");
    const revoked = base({ store, providerFor: providerFor("GitHub rejected the token. Run mvpb login github."), signIn: async () => { asked++; await store.set("github", "new"); return true; } });
    expect(await preflight(revoked.d)).toEqual([]);
    expect(asked).toBe(1);
    asked = 0;
    const flaky = base({ providerFor: providerFor("fetch failed"), signIn: async () => { asked++; return true; } });
    expect(await preflight(flaky.d)).toEqual([]);
    expect(asked).toBe(0);
  });
  test("no git is a problem", async () => {
    const { d } = base({ hasGit: () => false });
    expect((await preflight(d))[0]).toContain("git is not installed");
  });
});
